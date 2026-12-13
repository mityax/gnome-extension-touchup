import Adw from "gi://Adw";
import GObject from "gi://GObject";
import {settings} from "$src/settings";
import {buildPreferencesGroup, buildSwitchRow} from "$src/features/preferences/uiUtils";
import {_} from "$src/utils/i18n";

export class MiscPage extends Adw.PreferencesPage {
    static {
        GObject.registerClass(this);
    }

    constructor() {
        super({
            name: 'misc',
            title: _("Other"),
            icon_name: "preferences-other-symbolic",
        });

        this.add(buildPreferencesGroup({
            title: _("Floating Screen Rotate Button"),
            description: _("When auto-rotate is off, rotating your device triggers a temporary floating button in the " +
                "corner of the screen, offering a quick way to adjust orientation."),
            children: [
                buildSwitchRow({
                    title: _("Enable Floating Screen Rotate Button"),
                    subtitle: _("Toggle to enable or disable the floating screen rotate button feature"),
                    setting: settings.screenRotateUtils.floatingScreenRotateButtonEnabled
                }),
            ]
        }));

        BETA:
            this.add(buildPreferencesGroup({
                title: _("Virtual Touchpad"),
                description: _("Use your devices as a touchpad when connected to an external monitor."),
                children: [
                    buildSwitchRow({
                        title: _("Enable Virtual Touchpad"),
                        subtitle: _("Toggle to enable or disable the virtual touchpad feature"),
                        setting: settings.virtualTouchpad.enabled,
                    }),
                ]
            }));
    }
}
