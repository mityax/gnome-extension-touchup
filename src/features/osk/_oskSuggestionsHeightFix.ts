//@ts-ignore
import * as Keyboard from 'resource:///org/gnome/shell/ui/keyboard.js';

import {PatchManager} from "$src/core/patchManager";
import ExtensionFeature from "$src/core/extensionFeature";


/**
 * This feature works around a long-standing issue in the OSK, that causes visible jumps in keyboard size
 * during re-population of the typing suggestions.
 *
 * Related issues:
 *  - https://gitlab.gnome.org/GNOME/gnome-shell/-/work_items/8255
 *  - https://gitlab.gnome.org/GNOME/gnome-shell/-/work_items/7849
 *
 * The approach is simple and unparameterized: We listen to changes in the suggestion bar's allocated size,
 * and disallow it to reduce its height, setting the last measured height as fixed height whenever shrinking
 * is observed.
 *
 * Notice: Once the issues linked above are solved, this feature becomes obsolete.
 */
export class OskSuggestionsHeightFix extends ExtensionFeature {
    private _keyboard: Keyboard.Keyboard | null = null;

    constructor(_pm: PatchManager, keyboard: Keyboard.Keyboard) {
        super(_pm);

        if (keyboard != null) {
            this.onNewKeyboard(keyboard);
        }
    }

    onNewKeyboard(keyboard: Keyboard.Keyboard) {
        this._keyboard = keyboard;

        let lastSize = 0;

        this.pm.connectTo(keyboard._suggestions, 'notify::allocation', () => {
            if (keyboard._suggestions.height < lastSize) {
                keyboard._suggestions.height = lastSize;
            }
            lastSize = keyboard._suggestions.height;
        });
    }

    destroy() {
        if (this._keyboard !== null) {
            this._keyboard._suggestions.height = null;
        }

        super.destroy();
    }
}
