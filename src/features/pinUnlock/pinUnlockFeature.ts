import Clutter from 'gi://Clutter';
import St from 'gi://St';
import GObject from "gi://GObject";

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
// @ts-ignore: Module missing in girs
import * as Keyboard from 'resource:///org/gnome/shell/ui/keyboard.js';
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
// @ts-ignore: Module missing in girs
import {ScreenShield} from 'resource:///org/gnome/shell/ui/screenShield.js';

import ExtensionFeature from "../../core/extensionFeature";
import {PatchManager} from "$src/core/patchManager";
import * as Widgets from "$src/utils/ui/widgets";
import {Ref} from "$src/utils/ui/widgets";
import {PinBackend, PinpamPinBackend} from "$src/features/pinUnlock/pinBackends";
import TouchUpExtension from "$src/extension";
import {TouchModeService} from "$src/services/touchModeService";
import {settings} from "$src/settings";
import {debounce} from "$src/utils/debounce";
import {clamp} from "$src/utils/utils";
import Graphene from "gi://Graphene";
import {logger} from "$src/core/logging";


export class PinUnlockFeature extends ExtensionFeature {
    private _backend: PinBackend;
    private _childPm?: PatchManager;
    private _isUsingCustomAuthService: boolean = false;
    private _inhibitOSK = false;
    private readonly _authPrompt = new Ref<AuthPrompt>();
    private readonly _debouncedUpdatePAMServiceName: () => Promise<void>;
    private readonly _pinPad: PinPad;

    constructor(pm: PatchManager) {
        super(pm);

        this._backend = new PinpamPinBackend();
        this._debouncedUpdatePAMServiceName = debounce(
            () => this._updatePAMServiceName(),
            100,
        );

        this._pinPad = new PinPad({
            onClicked: (val) => this._authPrompt.current!._passwordEntry.text += val.toString(),
            onBackspace: () => this._authPrompt.current!._passwordEntry.text = this._authPrompt.current!._passwordEntry.text.slice(0, -1),
            onSubmit: () => this._authPrompt.current!._activateNext(),
            pinLength: settings.pinUnlock.pinLength.get(),
            autoSubmit: settings.pinUnlock.autoSubmit.get(),
            showSubmitButton: true,
        });
        this._pinPad.connect("destroy", () => {
            logger.info("destroyed!!");
        })

        const self = this;

        this.pm.connectTo(Main.screenShield, 'lock-screen-shown', async () => {
            await self._debouncedUpdatePAMServiceName();
            self._updatePinPadVisibility();
            this._updatePinPadPosition();  // moves the pin pad below the screen
        });

        this.pm.connectTo(TouchUpExtension.instance!.getFeature(TouchModeService)!, 'changed', async () => {
            await self._debouncedUpdatePAMServiceName();
        });

        // Show/hide the pin pad depending on auth prompt status:
        this.pm.appendToMethod(AuthPrompt.prototype, 'setQuestion', function (this: AuthPrompt, question: string) {
            self._updatePinPadVisibility(question);
        });

        // Show/hide the notification box depending on pin pad visibility to avoid visual clutter and potential overlap:
        this.pm.appendToMethod(UnlockDialog.prototype, '_setTransitionProgress', function(this: UnlockDialog, progress: number) {
            const opacity = this._clock.opacity;
            this._notificationsBox.set({
                opacity: opacity,
                visible: opacity > 0,  // important in case of overlap with the pin pad
            });
            self._updatePinPadPosition(this, progress);
        });

        // Before the screenshield is deactivated, hide the pin pad to make sure it is not destroyed with the
        // unlock dialog:
        this.pm.appendToMethod(ScreenShield.prototype, 'deactivate', () => {
            this._hidePinPad();
        });

        // Enable/disable the OSK depending on pin pad visibility:
        this.pm.patchMethod(Keyboard.Keyboard.prototype, 'open', function (this: Keyboard.Keyboard, origMethod, ...args) {
            if (!self._inhibitOSK) {
                origMethod.call(this, ...args);
            }
        });
    }

    async initialize(): Promise<void> {
        // In case this feature/the extension is enabled when already on lockscreen, update the service
        // name directly:
        void this._debouncedUpdatePAMServiceName();
    }

    private async _updatePAMServiceName() {
        const touchMode = TouchUpExtension.instance!.getFeature(TouchModeService)?.isTouchModeActive;

        const shouldUseCustom = (
            await this._backend.isAvailable()
            && await this._backend.isEnabledForCurrentUser()
            && !(settings.pinUnlock.onlyInTouchMode.get() && !touchMode)
        );

        if (shouldUseCustom && !this._isUsingCustomAuthService) {
            this._useCustomPAMServiceName();
        } else if (!shouldUseCustom && this._isUsingCustomAuthService) {
            this._useDefaultPamServiceName();
        }
    }

    _useDefaultPamServiceName() {
        this._childPm?.destroy();
        this._childPm = undefined;
        this._isUsingCustomAuthService = false;

        this._triggerRebuildAuthPrompt();
    }

    /**
     * Sets up the Shell such that it uses a custom PAM service name
     */
    _useCustomPAMServiceName() {
        this._childPm?.destroy();
        this._childPm = this.pm.fork("auth-service");
        this._isUsingCustomAuthService = true;

        // Disable gdm-switchable-auth (SSSD), as it would otherwise handle the password instead of the service
        // patched below:
        this._childPm.patchMethod(AuthServicesSSSDSwitchable, 'isEnabled', () => false);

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

        this._triggerRebuildAuthPrompt();
    }

    private _triggerRebuildAuthPrompt() {
        Main.screenShield._dialog._maybeDestroyAuthPrompt();   // destroy the existing authPrompt...
        Main.screenShield._dialog._showPrompt();               // ... to have a new one created
    }

    _updatePinPadVisibility(hint?: string) {
        const authPrompt = Main.screenShield._dialog?._authPrompt;
        hint ??= authPrompt?._passwordEntry?.hintText;

        const shouldShow = (
            !!hint
            && this._isUsingCustomAuthService
            && this._backend.isPinPrompt(hint)
        );

        if (shouldShow && (!this._isPinPadVisible || this._authPrompt.current !== authPrompt)) {
            this._pinPad.resetState();
            this._showPinPad();
        } else if (!shouldShow && this._isPinPadVisible) {
            this._hidePinPad();
        }
    }

    _showPinPad() {
        const authPrompt = Main.screenShield._dialog?._authPrompt;

        if (!authPrompt) return;  // invalid state; no auth prompt exists yet

        this._hidePinPad();
        this._authPrompt.set(authPrompt);

        Main.screenShield._dialog.add_child(this._pinPad);

        this._inhibitOSK = true;
        authPrompt._entryArea!.hide();

        this._updatePinPadPosition(Main.screenShield._dialog);
    }

    _hidePinPad() {
        this._inhibitOSK = false;
        this._pinPad.get_parent()?.remove_child(this._pinPad);
        this._authPrompt.take()?._entryArea?.show();
    }

    get _isPinPadVisible() {
        return !!this._pinPad.get_parent();
    }

    _updatePinPadPosition(dialog?: UnlockDialog, progress: number = 0) {
        if (!dialog) {
            this._pinPad.y = global.screenHeight;
            return;
        }

        progress = dialog._adjustment.value;

        const promptBox = dialog._promptBox as St.Widget;
        const pos = promptBox.get_transformed_extents();
        const monitor = Main.layoutManager.findMonitorForActor(promptBox)!;
        const userWellHeight = dialog._authPrompt?._userWell?.get_height();

        const targetY = pos.get_y() + userWellHeight;

        this._pinPad.set({
            x: monitor.x + monitor.width / 2 - this._pinPad.width / 2,
            y: pos.get_y() !== 0
                ? targetY + (monitor.height - targetY) * (1 - progress)
                : monitor.height,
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
    private readonly _pinLength: number | null;
    private readonly _autoSubmit: boolean;
    private readonly _showSubmitButton: boolean;

    private readonly _dotsRow = new Ref<Widgets.Row>();

    private _length: number = 0;

    static {
        GObject.registerClass(this);
    }

    constructor(props: {
        onClicked: (val: number) => void,
        onBackspace: () => void,
        onSubmit: () => void,
        pinLength?: number,
        autoSubmit?: boolean
        showSubmitButton?: boolean,
    }) {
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

        this._pinLength = props.pinLength ?? null;
        this._autoSubmit = props.autoSubmit ?? false;
        this._showSubmitButton = props.showSubmitButton ?? true;

        for (const row of this._buildNumberButtonRows()) {
            this.add_child(row);
        }

        this._setLength(0);  // create initial dots
    }


    private _buildNumberButtonRows() {
        const numberButton = (val: number) =>  {
            return new Widgets.Button({
                styleClass: 'touchup-pin-unlock-pad__number-button keyboard-key default-key',
                label: val.toString(),
                canFocus: false,
                onClicked: () => this._onNumberButtonClicked(val),
            });
        }

        return [
            new Widgets.Row({
                ref: this._dotsRow,
                styleClass: 'touchup-pin-unlock-pad__dots-row',
                xExpand: true,
                xAlign: Clutter.ActorAlign.CENTER,
                yAlign: Clutter.ActorAlign.CENTER,
            }),
            new Widgets.Row({
                children: [ numberButton(1), numberButton(2), numberButton(3) ],
                xExpand: true,
                xAlign: Clutter.ActorAlign.CENTER,
            }),
            new Widgets.Row({
                children: [ numberButton(4), numberButton(5), numberButton(6) ],
                xExpand: true,
                xAlign: Clutter.ActorAlign.CENTER,
            }),
            new Widgets.Row({
                children: [ numberButton(7), numberButton(8), numberButton(9) ],
                xExpand: true,
                xAlign: Clutter.ActorAlign.CENTER,
            }),
            new Widgets.Row({
                children: [
                    new Widgets.Button({
                        iconName: 'edit-clear-symbolic',
                        onClicked: () => this._onBackspaceButtonClicked(),
                        canFocus: false,
                    }),
                    numberButton(0),
                    new Widgets.Button({
                        iconName: 'go-next-symbolic',
                        onClicked: () => this._onSubmit(),
                        opacity: this._showSubmitButton ? 255 : 0,  // still add the button when disabled, to keep consistent spacing
                        reactive: this._showSubmitButton,
                        canFocus: false,
                    }),
                ],
                xExpand: true,
                xAlign: Clutter.ActorAlign.CENTER,
            })
        ]
    }

    private _onNumberButtonClicked(val: number) {
        this._onClicked(val);
        this._setLength(this._length + 1);
    }

    private _onBackspaceButtonClicked() {
        this._onBackspace();
        this._setLength(this._length - 1);
    }

    private _setLength(number: number) {
        this._length = Math.max(0, number);

        if (this._autoSubmit && this._length == this._pinLength) {
            this._onSubmit();
        }

        this._updateDotsRow(number);
    }

    private _updateDotsRow(number: number) {
        const existingDots = this._dotsRow.current!.get_n_children();
        const neededDots = clamp(this._pinLength ?? number, 0, 10);

        // Add missing dots:
        for (let i = 0; i < neededDots - existingDots; i++) {
            this._dotsRow.current!.add_child(new Widgets.Bin({
                styleClass: 'touchup-pin-unlock-pad__dots-row__dot',
                yExpand: false,
                yAlign: Clutter.ActorAlign.CENTER,
                pivotPoint: new Graphene.Point({x: 0.5, y: 0.5}),
            }));
        }

        // Remove excessive dots:
        for (let i = 0; i < existingDots - neededDots; i++) {
            this._dotsRow.current!.remove_child(this._dotsRow.current!.lastChild);
        }

        // Update dot filled state:
        for (let i = 0; i < neededDots; i++) {
            const dot = this._dotsRow.current!.get_child_at_index(i) as Widgets.Bin;

            if (i < number) {
                dot.add_style_class_name('touchup-pin-unlock-pad__dots-row__dot--filled');
                dot.ease({
                    scaleX: 1.5,
                    scaleY: 1.5,
                    duration: 300,
                    mode: Clutter.AnimationMode.EASE_OUT_BOUNCE,
                });
            } else {
                dot.remove_style_class_name('touchup-pin-unlock-pad__dots-row__dot--filled');
                dot.ease({
                    scaleX: 1,
                    scaleY: 1,
                    duration: 250,
                    mode: Clutter.AnimationMode.EASE_OUT,
                });
            }
        }
    }

    resetState() {
        this._setLength(0);
    }
}
