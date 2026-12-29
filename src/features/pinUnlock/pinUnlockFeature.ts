import Clutter from 'gi://Clutter';
import St from 'gi://St';
import GObject from "gi://GObject";

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
// @ts-ignore: Module missing in girs
import {Role} from 'resource:///org/gnome/shell/gdm/authServices.js';
// @ts-ignore: Module missing in girs
import {AuthServicesLegacy} from 'resource:///org/gnome/shell/gdm/authServicesLegacy.js';
// @ts-ignore: Module missing in girs
import {AuthServicesSSSDSwitchable} from 'resource:///org/gnome/shell/gdm/authServicesSSSDSwitchable.js';
// @ts-ignore: Module missing in girs
import {AuthPrompt} from 'resource:///org/gnome/shell/gdm/authPrompt.js';
// @ts-ignore: Module missing in girs
import {UnlockDialog} from 'resource:///org/gnome/shell/ui/unlockDialog.js';

import ExtensionFeature from "../../core/extensionFeature";
import {PatchManager} from "$src/core/patchManager";
import * as Widgets from "$src/utils/ui/widgets";
import {Ref} from "$src/utils/ui/widgets";
import {PinBackend, PinpamPinBackend} from "$src/features/pinUnlock/pinBackends";
import {logger} from "$src/core/logging";


export class PinUnlockFeature extends ExtensionFeature {
    private _backend: PinBackend;
    private _childPm?: PatchManager;
    private _isUsingCustomAuthService: boolean = false;
    private readonly _authPrompt = new Ref<AuthPrompt>();

    constructor(pm: PatchManager) {
        super(pm);

        this._backend = new PinpamPinBackend();

        const self = this;

        // Update the PAM service name whenever the lockscreen is opened:
        this.pm.appendToMethod(UnlockDialog.prototype, 'open', async function(this: UnlockDialog){
            void self._updatePAMServiceName();
        });

        // Show/hide the pin pad depending on auth prompt status:
        this.pm.appendToMethod(AuthPrompt.prototype, 'setQuestion', function (this: AuthPrompt, question: string) {
            if (self._isUsingCustomAuthService && self._backend.isPinPrompt(question)) {
                self._showPinPad(this);
            } else {
                self._hidePinPad();
            }
        });

        // Show/hide the notification box depending on pin pad visibility to avoid visual clutter and potential overlap:
        this.pm.appendToMethod(UnlockDialog.prototype, '_setTransitionProgress', function(this: UnlockDialog, progress: number) {
            const opacity = this._clock.opacity;
            this._notificationsBox.set({
                opacity: opacity,
                visible: opacity > 0,  // important in case of overlap with the pin pad
            });
        })
    }

    async initialize(): Promise<void> {
        // In case this feature/the extension is enabled when already on lockscreen, update the service
        // name directly:
        void this._updatePAMServiceName();
    }

    private async _updatePAMServiceName() {
        if (!this._isUsingCustomAuthService
            && await this._backend.isAvailable()
            && await this._backend.isEnabledForCurrentUser()) {
            logger.info("Pin unlock is set up and enabled.");
            this._useCustomPAMServiceName();
        } else if (this._isUsingCustomAuthService) {
            this._useDefaultPamServiceName();
        }
    }

    _useDefaultPamServiceName() {
        this._childPm?.destroy();
        this._childPm = undefined;
        this._isUsingCustomAuthService = false;

        // Start over with a new auth prompt, which now runs unpatched. Destroying the old one cancels its
        // PAM conversation while pinpam is still waiting for input, so no PIN attempt is used:

        // @ts-ignore: type hint for `ScreenShield._dialog` missing
        const dialog = Main.screenShield._dialog;
        dialog._maybeDestroyAuthPrompt();
        dialog._showPrompt();
    }

    /**
     * Sets up the Shell such that it uses a custom PAM service name
     */
    _useCustomPAMServiceName() {
        this._childPm?.destroy();
        this._childPm = this.pm.fork("auth-service");
        this._isUsingCustomAuthService = true;

        // gdm-switchable-auth (SSSD) would otherwise handle the password instead of the service patched below:
        this._childPm.patchMethod(AuthServicesSSSDSwitchable, 'isEnabled',
            () => () => false);

        const pamServiceName = this._backend.getPamServiceName();
        const originalServiceName = AuthServicesLegacy.RoleToService[Role.PASSWORD];

        // GNOME Shell names the password service in two places:
        // 1. The role table, which decides what service gets started:
        this._childPm.setProperty(AuthServicesLegacy.RoleToService, Role.PASSWORD, pamServiceName);

        // 2. The list of login mechanisms, which decides whose PAM messages are shown and answered:
        this._childPm.appendToMethod(
            AuthServicesLegacy.prototype,
            '_handleUpdateEnabledMechanisms',
            function (this: AuthServicesLegacy) {
                this._enabledMechanisms = this._enabledMechanisms.map(
                    (m: any) =>
                        m.serviceName === originalServiceName
                            ? {...m, serviceName: pamServiceName}
                            : m,
                );
            },
        );
    }

    _showPinPad(authPrompt: AuthPrompt) {
        if (authPrompt._entryArea instanceof Widgets.Column) {
            // Already patched
            return;
        }

        this._hidePinPad();
        this._authPrompt.set(authPrompt);

        // The AuthPrompt's `_mainBox` is a row, holding a back button and the `_entryArea`; we (1) take out the
        // latter, (2) put it in a new column with our `PinPad` and (3) inject that new column into the original
        // `_entryArea` slot:
        const index = authPrompt._mainBox.get_children().indexOf(authPrompt._entryArea);
        authPrompt._mainBox.remove_child(authPrompt._entryArea);  // (1)
        authPrompt._entryArea = new Widgets.Column({  // (2)
            yAlign: Clutter.ActorAlign.FILL,
            children: [
                authPrompt._entryArea,
                new PinPad({
                    onClicked: (val) => authPrompt._passwordEntry.text += val.toString(),
                    onBackspace: () => authPrompt._passwordEntry.text = authPrompt._passwordEntry.text.slice(0, -1),
                    onSubmit: () => authPrompt._activateNext(),
                    showSubmitButton: true,
                }),
            ]
        });
        authPrompt._mainBox.insert_child_at_index(authPrompt._entryArea, index);  // (3)

        // @ts-ignore: `Clutter.InputContentHintFlags.INHIBIT_OSK` missing in girs
        (authPrompt._passwordEntry as St.PasswordEntry).inputHints |= Clutter.InputContentHintFlags.INHIBIT_OSK;
    }

    _hidePinPad() {
        // If we currently have a patched auth prompt:
        // Undo the transformation from `_showPinPad`, by (1) taking out the original `_entryArea`, (2) destroying
        // our replacement `_entryArea` column with the `PinPad` and (3) putting the original `_entryArea` back in
        // its place:
        this._authPrompt.applyAndDispose((currentAuthPrompt) => {
            if (currentAuthPrompt._entryArea instanceof Widgets.Column) {
                const index = currentAuthPrompt._mainBox.get_children().indexOf(currentAuthPrompt._entryArea);

                const origEntryArea = currentAuthPrompt._entryArea.get_first_child();  // (1)
                origEntryArea.get_parent().remove_child(origEntryArea);

                currentAuthPrompt._entryArea.destroy();  // (2)

                currentAuthPrompt._entryArea = origEntryArea;  // (3)
                currentAuthPrompt._mainBox.insert_child_at_index(origEntryArea, index);

                // @ts-ignore: `Clutter.InputContentHintFlags.INHIBIT_OSK` missing in girs
                (currentAuthPrompt._passwordEntry as St.PasswordEntry).inputHints &= ~Clutter.InputContentHintFlags.INHIBIT_OSK;
            }
        });
    }

    destroy() {
        this._hidePinPad();
    }
}


class PinPad extends St.BoxLayout {
    private readonly _onClicked: (val: number) => void;
    private readonly _onBackspace: () => void;
    private readonly _onSubmit: () => void;

    static {
        GObject.registerClass(this);
    }

    constructor(props: {onClicked: (val: number) => void, onBackspace: () => void, onSubmit: () => void, showSubmitButton: boolean}) {
        super({
            styleClass: 'touchup-pin-unlock-pad',
            orientation: Clutter.Orientation.VERTICAL,
            xAlign: Clutter.ActorAlign.CENTER,
            yExpand: true,
            yAlign: Clutter.ActorAlign.CENTER,
        });

        this._onClicked = props.onClicked;
        this._onBackspace = props.onBackspace;
        this._onSubmit = props.onSubmit;

        for (const row of this._buildNumberButtonRows(props.showSubmitButton)) {
            this.add_child(row);
        }
    }


    private _buildNumberButtonRows(showSubmitButton: boolean) {
        const numberButton = (val: number) =>  {
            return new Widgets.Button({
                styleClass: 'touchup-pin-unlock-pad__number-button keyboard-key default-key bms-popup-blur-target',
                label: val.toString(),
                canFocus: false,
                onClicked: () => this._onClicked(val),
            });
        }

        return [
            new Widgets.Row({
                children: [ numberButton(1), numberButton(2), numberButton(3) ],
            }),
            new Widgets.Row({
                children: [ numberButton(4), numberButton(5), numberButton(6) ],
            }),
            new Widgets.Row({
                children: [ numberButton(7), numberButton(8), numberButton(9) ],
            }),
            new Widgets.Row({
                children: [
                    new Widgets.Button({
                        iconName: 'edit-clear-symbolic',
                        onClicked: () => this._onBackspace(),
                        canFocus: false,
                    }),
                    numberButton(0),
                    new Widgets.Button({
                        iconName: 'go-next-symbolic',
                        onClicked: () => this._onSubmit(),
                        opacity: showSubmitButton ? 255 : 0,  // still add the button when disabled, to keep consistent spacing
                        reactive: showSubmitButton,
                        canFocus: false,
                    }),
                ],
            })
        ]
    }
}
