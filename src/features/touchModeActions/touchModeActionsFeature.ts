import Gio from "gi://Gio";
import GLib from "gi://GLib";

import ExtensionFeature from "$src/core/extensionFeature";
import TouchUpExtension from "$src/extension";
import {TouchModeService} from "$src/services/touchModeService";
import {PatchManager} from "$src/core/patchManager";
import {settings} from "$src/settings";


export class TouchModeActionsFeature extends ExtensionFeature {
    private _queue = Promise.resolve();

    constructor(pm: PatchManager) {
        super(pm);

        this.pm.connectTo(
            TouchUpExtension.instance!.getFeature(TouchModeService)!,
            'changed',
            enabled => this._onTouchModeChanged(enabled),
        );
    }

    private async _onTouchModeChanged(enabled: boolean): Promise<void> {
        const setting = enabled
            ? settings.touchModeActions.touchModeActionsOnEnable
            : settings.touchModeActions.touchModeActionsOnDisable;
        const commands = setting.get();

        // Queue the commands (to avoid simultaneous runs on consecutive quick touch mode
        // switches), swallowing any errors to not break the chain:
        this._queue = this._queue
            .then(() => this._runCommands(commands, enabled))
            .catch((e) => this._onError(e));
    }

    private async _runCommands(commands: string[], touchModeEnabled: boolean): Promise<void> {
        const launcher = new Gio.SubprocessLauncher({
            flags: Gio.SubprocessFlags.STDIN_PIPE |
                   Gio.SubprocessFlags.STDOUT_PIPE |
                   Gio.SubprocessFlags.STDERR_PIPE,
        });
        launcher.setenv("TOUCHUP_VERSION", TouchUpExtension.instance?.metadata.version.toString(), false);
        launcher.setenv("TOUCH_MODE_ENABLED", touchModeEnabled ? '1' : '0', false);

        for (const command of commands) {
          try {
              const proc = launcher.spawnv([GLib.getenv('SHELL') ?? '/bin/sh', '-c', command]);

              const success = await proc.wait_check_async(null);
              console.log(`The process ${success ? 'succeeded' : 'failed'}`);
          } catch (e) {
              this._onError(e);
          }
        }
    }

    private _onError(e: any): any {
        throw new Error("Method not implemented.");
    }
}
