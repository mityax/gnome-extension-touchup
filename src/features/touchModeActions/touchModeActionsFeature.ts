import Gio from "gi://Gio";
import GLib from "gi://GLib";

import ExtensionFeature from "$src/core/extensionFeature";
import TouchUpExtension from "$src/extension";
import {TouchModeService} from "$src/services/touchModeService";
import {PatchManager} from "$src/core/patchManager";
import {settings} from "$src/settings";
import {logger} from "$src/core/logging";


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
            .then(() => this._runCommands(commands, enabled));
    }

    private async _runCommands(commands: string[], touchModeEnabled: boolean): Promise<void> {
        const launcher = new Gio.SubprocessLauncher({
            flags: Gio.SubprocessFlags.STDIN_PIPE |
                   Gio.SubprocessFlags.STDOUT_PIPE |
                   Gio.SubprocessFlags.STDERR_MERGE,
        });
        launcher.setenv("TOUCHUP_VERSION", TouchUpExtension.instance?.metadata.version.toString(), false);
        launcher.setenv("TOUCH_MODE_ENABLED", touchModeEnabled ? '1' : '0', false);

        for (const command of commands) {
          try {
              const proc = launcher.spawnv([GLib.getenv('SHELL') ?? '/bin/sh', '-c', command]);

              // @ts-ignore: return typehint misses `success`
              const [stdout, _] = await proc.communicate_utf8_async(null, null);

              if (proc.get_successful()) {
                  logger.info(`Touch mode action succeeded: '${command}'`);
              } else {
                  this._onError(command, stdout.trim().length > 0 ? stdout : null);
              }
          } catch (e) {
              this._onError(command, e);
          }
        }
    }

    private _onError(command: string, e: any): any {
        if (e !== null) {
            logger.warn(`Touch mode action failed: '${command}':\n${e}`);
        } else {
            logger.warn(`Touch mode action failed (without any output): '${command}'`);
        }
    }
}
