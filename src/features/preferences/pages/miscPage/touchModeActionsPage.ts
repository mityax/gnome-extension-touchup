import {settings} from "$src/settings";
import Adw from "gi://Adw";
import GLib from "gi://GLib";
import GObject from "gi://GObject";
import Gtk from "gi://Gtk";
import {StringListSetting} from "../../backend";
import {buildPreferencesGroup} from "../../uiUtils";

export class TouchModeActionsPage extends Adw.PreferencesPage {
    static {
        GObject.registerClass(this);
    }

    constructor() {
        super({
            name: 'touch-mode-actions',
            title: "Touch Mode Actions",
            icon_name: "org.gnome.Settings-secure-shell-symbolic",
        });

        const [enableActionsList, enableActionsAddButton] = buildCommandListRow({
            setting: settings.touchModeActions.touchModeActionsOnEnable,
        });
        this.add(buildPreferencesGroup({
            title: "Enable Actions",
            description: "Commands to run whenever the Shell's touch mode is enabled.",
            headerSuffix: enableActionsAddButton,
            children: [ enableActionsList ],
        }));

        const [disableActionsList, disableActionsAddButton] = buildCommandListRow({
            setting: settings.touchModeActions.touchModeActionsOnDisable,
        });
        this.add(buildPreferencesGroup({
            title: "Disable Actions",
            description: "Commands to run whenever the Shell's touch mode is disabled.",
            headerSuffix: disableActionsAddButton,
            children: [ disableActionsList ],
        }));

        this.add(buildPreferencesGroup({
            children: [
              buildInfoCard(),
            ]
        }));
    }
}


function buildCommandListRow(props: { setting: StringListSetting<string> }): [Gtk.Widget, Gtk.Button] {
    const box = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
    });
    const list = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
    });

    function addItem(command?: string) {
        const card = new Gtk.Box({
            cssClasses: ['card', 'card-row', 'padding-normal', 'touch-actions-page__command'],
            orientation: Gtk.Orientation.HORIZONTAL,
        });

        const entry = new Gtk.Entry({
            hexpand: true,
            text: command ?? "",
            cssClasses: ['touch-actions-page__command__entry'],
            placeholderText: "Command To Run…",
        });
        entry.connect('notify::text', () => {
            updateAddButtonSensitive();
            updateSetting();
        });

        const btn = new Gtk.Button({ iconName: 'list-remove-symbolic' });
        btn.connect('clicked', () => {
            list.remove(card);
            updateAddButtonSensitive();
            updateSetting();
        });

        card.append(entry);
        card.append(btn);

        list.append(card);
        updateAddButtonSensitive();
    }

    /** Get all items currently set, as a string array */
    function getCurrentItems(): string[] {
        const res = [];
        for (const card of list) {
            const entry = card.get_first_child() as Gtk.Entry;
            res.push(entry.get_text().trim());
        }
        return res;
    }

    function updateSetting() {
        const res = getCurrentItems().filter(i => i.trim().length !== 0);
        props.setting.set(res);
    }

    function updateAddButtonSensitive() {
        addButton.sensitive = getCurrentItems().length == 0 || !!getCurrentItems().at(-1)?.trim();
    }

    const addButton = new Gtk.Button({
        iconName: 'list-add-symbolic',
        //label: "New Command",
        vexpand: false,
        valign: Gtk.Align.CENTER,
    });
    addButton.connect('clicked', () => addItem());

    for (let command of props.setting.get()) {
        addItem(command);
    }

    box.append(list);

    return [box, addButton];
}


function buildInfoCard(): Gtk.Widget {
    const card = new Gtk.Box({
        cssClasses: ["card", "padding-normal"],
        orientation: Gtk.Orientation.VERTICAL,
    });

    card.append(new Gtk.Label({
        label: "How to Use",
        cssClasses: ["heading"],
        marginBottom: 10,
        hexpand: true,
        halign: Gtk.Align.START,
    }));

    card.append(new Gtk.Label({
      label: 'Your commands will be run sequentially as listed above by your system\'s configured shell (i.e. <tt>\$SHELL</tt>, ' +
             `which currently points to <tt>${GLib.getenv('SHELL')}</tt>). The environment variables as seen by GNOME Shell ` +
             'are passed through.\n\n' +
             'Additional available variables are:\n\n' +
             '• <tt>\$TOUCH_MODE_ENABLED</tt> – <tt>1</tt> if enabled, <tt>0</tt> otherwise\n' +
             '• <tt>\$TOUCHUP_VERSION</tt> – TouchUp version (an integer)',
        useMarkup: true,
        wrap: true,
        naturalWrapMode: Gtk.NaturalWrapMode.WORD,
        halign: Gtk.Align.FILL,
        xalign: 0,
    }));

    return card;
}
