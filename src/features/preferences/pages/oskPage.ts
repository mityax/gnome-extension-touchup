import Adw from "gi://Adw";
import GObject from "gi://GObject";
import {settings} from "$src/settings";
import Gtk from "gi://Gtk";
import {
    buildPreferencesGroup,
    buildSpinRow,
    buildSwitchRow,
    buildToggleButtonRow
} from "$src/features/preferences/uiUtils";
import {_} from "$src/utils/i18n";

export class OskPage extends Adw.PreferencesPage {
    static {
        GObject.registerClass(this);
    }

    constructor() {
        super({
            name: 'osk',
            title: _("OSK"),
            icon_name: "input-keyboard-symbolic",
        });

        this.add(buildPreferencesGroup({
            title: _("OSK Key Popups"),
            description: _("Configure the popups appearing when pressing a button in the On-Screen-Keyboard (OSK)."),
            children: [
                buildSwitchRow({
                    title: _("Enable OSK Key Popups"),
                    subtitle: _("Toggle to enable or disable the OSK key popup feature"),
                    setting: settings.osk.keyPopups.enabled
                }),
                buildToggleButtonRow({
                    title: _("Popup Style"),
                    subtitle: _("Specify how prominent key popups should be"),
                    items: [
                        { label: _("Accent"), value: "accent" },
                        { label: _("Subtle"), value: "subtle" },
                    ],
                    setting: settings.osk.keyPopups.style,
                }),
                buildSpinRow({
                    title: _("Popup Duration"),
                    subtitle: _("Set how long (in milliseconds) to show the OSK key popups"),
                    setting: settings.osk.keyPopups.duration,
                    adjustment: new Gtk.Adjustment({
                        lower: settings.osk.keyPopups.duration.min,
                        upper: settings.osk.keyPopups.duration.max,
                        step_increment: 1,
                        page_increment: 10,
                    }),
                })
            ]
        }));

        this.add(buildPreferencesGroup({
            title: _("OSK Gestures"),
            description: _("Fine-tune how the OSK reacts to touch events."),
            children: [
                buildSwitchRow({
                    title: _("Enable Swipe-To-Close"),
                    subtitle: _("Enable this if you'd like to swipe down the OSK to smoothly close it"),
                    setting: settings.osk.gestures.swipeToClose.enabled,
                }),
                buildSwitchRow({
                    title: _("Enable Extended Keys"),
                    subtitle: _("Taps near to or between keys will register as keypresses, helping you avoid missed " +
                        "keys"),
                    setting: settings.osk.gestures.extendKeys.enabled,
                }),
            ]
        }));

        this.add(buildPreferencesGroup({
            title: _("Quick Paste Action"),
            description: _("Show a quick paste action button in the OSK suggestion bar when having copied " +
                "something to the clipboard recently."),
            children: [
                buildSwitchRow({
                    title: _("Enable OSK Quick Paste Action"),
                    subtitle: _("Whether to enable the OSK quick paste action button or not"),
                    setting: settings.osk.quickPasteAction.enabled,
                }),
            ]
        }));

        this.add(buildPreferencesGroup({
            title: _("Space Bar IME Switching"),
            description: _("Switch keyboard layouts by swiping the space bar."),
            children: [
                buildSwitchRow({
                    title: _("Enable Space Bar IME Switching"),
                    subtitle: _("Whether to enable the space bar IME switching gesture or not"),
                    setting: settings.osk.spaceBarIMESwitching.enabled,
                }),
                buildToggleButtonRow({
                    title: _("Space Bar IME Indicator Mode"),
                    subtitle: _("Choose which layouts to show in the space bar"),
                    items: [
                        { label: _('All'),     value: 'all' },
                        { label: _('Current'), value: 'current' },
                        { label: _('None'),    value: 'none' },
                    ],
                    setting: settings.osk.spaceBarIMESwitching.indicatorMode,
                }),
            ]
        }));
    }
}
