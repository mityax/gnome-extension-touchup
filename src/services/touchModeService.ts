import ExtensionFeature from "$src/core/extensionFeature";
import {PatchManager} from "$src/core/patchManager";


export class TouchModeService extends ExtensionFeature<{
    'changed': [boolean],
    'enabled': [],
    'disabled': [],
}> {
    private _enforceTouchMode: boolean = false;

    constructor(pm: PatchManager) {
        super(pm);

        this.pm.connectTo(
            global.stage.context.get_backend().get_default_seat(),
            'notify::touch-mode',
            () => this._onChanged(),
        );
    }

    private _onChanged() {
        this.emit(this.isTouchModeActive ? 'enabled' : 'disabled');
        this.emit('changed', this.isTouchModeActive);
    }

    get isTouchModeActive(): boolean {
        return this.enforceTouchMode || global.stage.context.get_backend().get_default_seat().touchMode;
    }

    get enforceTouchMode(): boolean {
        return this._enforceTouchMode;
    }

    set enforceTouchMode(value: boolean) {
        const oldValue = this._enforceTouchMode;
        this._enforceTouchMode = value;

        if (oldValue != value) {
            this._onChanged();
        }
    }
}
