import {RestartButton} from "$src/features/developmentTools/restartButton";
import * as Main from "resource:///org/gnome/shell/ui/main.js";
import {DevelopmentLogDisplayButton} from "$src/features/developmentTools/logDisplay";
import * as Widgets from "$src/utils/ui/widgets";
import {Ref} from "$src/utils/ui/widgets";
import Clutter from "gi://Clutter";
import {css} from "$src/utils/ui/css";
import Graphene from "gi://Graphene";
import {DevToolButton, DevToolToggleButton} from "$src/features/developmentTools/developmentToolButton";
import TouchUpExtension from "$src/extension";
import {HotRestartButton} from "$src/features/developmentTools/hotRestartButton";
import GLib from "gi://GLib";
import EventSource from "$src/utils/eventSource";
import {_hotReloadExtension, BUILD_OUTPUT_DIR} from "$src/features/developmentTools/developmentReloadUtils";
import ExtensionFeature from "$src/core/extensionFeature";
import {PatchManager} from "$src/core/patchManager";
import {debounce} from "$src/utils/debounce";
import {SendTestNotificationsButton} from "$src/features/developmentTools/sendTestNotificationsButton";
import {TouchModeService} from "$src/services/touchModeService";
import {logger} from "$src/core/logging";
import {Delay} from "$src/utils/delay";
import {ActorPickerButton} from "$src/features/developmentTools/actorPickerButton";
import St from "gi://St";


const watchEventUrl = GLib.getenv("TOUCHUP_WATCH_EVENT_URL")?.replace(/\/$/, ""); // remove trailing slash


type _PersistedState = {
    enforceTouchMode: boolean,
    showLogDisplays: boolean,
};


export class DevelopmentTools extends ExtensionFeature {
    private readonly actorPickerButton = new Ref<ActorPickerButton>();

    // Note: This is intentionally not a patch; this is state that needs to be persisted through hot-reloads.
    // Since the DevelopmentTools code will not be included in release builds this is not a problem for code review.
    private _hotRestartButton: Ref<HotRestartButton> = new Ref();

    get _persistedState(): _PersistedState {
        // @ts-ignore
        return window._touchUpPersistedState ??= {
            enforceTouchMode: false,
            showLogDisplays: true,
        };
    }

    constructor(pm: PatchManager) {
        super(pm);
        this._setupDevToolBar();
        this._setupLiveReload();
        this._setupKeyboardShortcuts();

        // Set the [enforceTouchMode] from the persisted state:
        TouchUpExtension.instance!.getFeature(TouchModeService)!.enforceTouchMode =
            this._persistedState.enforceTouchMode;
    }

    private buildToolbar() {
        return [
            new Widgets.Label({
                text: 'TouchUp DevTools',
                yAlign: Clutter.ActorAlign.CENTER,
            }),
            new Widgets.Bin({width: 25}),
            new DevelopmentLogDisplayButton({
                initialValue: this._persistedState.showLogDisplays,
                onPressed: (v) => this._persistedState.showLogDisplays = v,
            }),
            new Widgets.Bin({ width: 10 }),
            new DevToolButton({
                label: 'Open Extension Preferences',
                icon: 'org.gnome.Settings-symbolic',
                onPressed: () => GLib.spawn_async(
                    null, ['/bin/sh', '-c', `gnome-extensions prefs "${TouchUpExtension.instance!.metadata.uuid}"`],
                    null, GLib.SpawnFlags.DEFAULT,
                ),
            }),
            new Widgets.Bin({width: 10}),
            new DevToolToggleButton({
                label: 'Enforce touch-mode',
                icon: 'phone-symbolic',
                initialValue: this._persistedState.enforceTouchMode,
                onPressed: (v) => {
                    this._persistedState.enforceTouchMode = v;
                    TouchUpExtension.instance!.getFeature(TouchModeService)!.enforceTouchMode = v;
                }
            }),
            new Widgets.Bin({width: 10}),
            new DevToolToggleButton({
                label: 'Switch Shell Theme',
                icon: 'display-brightness-symbolic',
                initialValue: Main.sessionMode.colorScheme === 'prefer-light',
                onPressed: (v) => {
                    Main.sessionMode.colorScheme = v ? 'prefer-light' : 'prefer-dark';
                    St.Settings.get().notify('color-scheme');
                }
            }),
            new Widgets.Bin({width: 10}),
            new SendTestNotificationsButton(),
            new Widgets.Bin({width: 10}),
            new ActorPickerButton({
                ref: this.actorPickerButton,
            }),
            new Widgets.Bin({width: 2, style: css({backgroundColor: 'lightgray', margin: "3px 10px"})}),  // visual divider
            new RestartButton(),
            new Widgets.Bin({width: 10}),
            new HotRestartButton({
                extensionUuid: TouchUpExtension.instance!.metadata.uuid,
                ref: this._hotRestartButton,
            }),
        ];
    }

    private _setupDevToolBar() {
        this.pm.patch(() => {
            const box = new Widgets.Row({
                yExpand: false,
                style: css({
                    border: '1px solid #cbcbcb',
                    borderRadius: '25px',
                    padding: '0 10px',
                    margin: '3px 15px',
                }),
                scaleX: 0.8,
                scaleY: 0.8,
                pivotPoint: new Graphene.Point({x: 0.5, y: 0.5}),
                children: this.buildToolbar(),
            });

            //@ts-ignore
            Main.panel._rightBox.insert_child_at_index(box, 0);

            return () => box.destroy();
        });
    }

    private _setupLiveReload(isRetry?: boolean) {
        if (!watchEventUrl || !BUILD_OUTPUT_DIR) return;

        const source = new EventSource(watchEventUrl);

        let stopRebuildIndicator: (() => any) | undefined;

        source.on('rebuild-started', () => {
            logger.debug("Rebuild started");
            stopRebuildIndicator = this._hotRestartButton.current?.notifyRebuildStarted();
        });

        source.on('rebuild-failed', (data) => {
            logger.debug("Rebuild failed");
            const error = JSON.parse(data)['error'] as {message: string, stack: string};
            stopRebuildIndicator?.();
            logger.error(`Rebuilding failed: ${error.message}\n${error.stack}`);
        });

        source.on('rebuild-finished', debounce((data) => {
            logger.debug("Rebuild finished");
            _hotReloadExtension(TouchUpExtension.instance!.metadata.uuid, {
                baseUri: `file://${BUILD_OUTPUT_DIR}`,
                // `data` is a JSON-string containing info about changed files, e.g.:
                //   {"added":[],"removed":[],"updated":["src/extension.ts"]}
                // We're lazy here and just check whether '.js"' or '.ts"' is present in that string:
                stylesheetsOnly: !/\.[jt]s"/.test(data),
            }).catch((e) => void logger.error("Error during auto-hot-reloading extension: ", e));

            stopRebuildIndicator?.();
        }, 300));

        this.pm.patch(() => {
            source.start()
                .then(_ => logger.debug(`[Live-reload] Connected to ${watchEventUrl}`))
                .catch((e) => {
                    // Retry once again after 3 seconds in case the server is not yet up:
                    if (!isRetry) {
                        Delay.s(3).then(() => this._setupLiveReload(true));
                    } else {
                        logger.error(`[Live-reload] Failed connect to dev server (at ${watchEventUrl}) twice, giving up:`, e);
                    }
                });

            return () => source.close();
        });
    }

    private _setupKeyboardShortcuts() {
        // TODO: Add keybinding:
        //this.pm.patch(() => {
        //    Main.wm.addKeybinding(
        //        'touchup-actor-picker',
        //        new Gio.Settings({schema_id: WindowManager.SHELL_KEYBINDINGS_SCHEMA}),
        //        Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
        //        Shell.ActionMode.ALL,
        //        () => this.actorPickerButton.current?.trigger(),
        //    );
        //    return () => Main.wm.removeKeybinding('touchup-actor-picker');
        //})
    }
}
