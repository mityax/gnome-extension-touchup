import Clutter from "gi://Clutter";
// @ts-ignore: module missing in girs
import {GrabHelper} from 'resource:///org/gnome/shell/ui/grabHelper.js';
import EventEmitter from "../eventEmitter";
import St from "gi://St";
import {Ref} from "$src/utils/ui/widgets";

const MIN_DIST = 1;  // minimum distance considered a movement, in touchpad coordinates

export type TouchpadSwipeGestureState = {
    deltaX: number;
    deltaY: number;
    totalDeltaX: number;
    totalDeltaY: number;
    axis: Axis | null;
    state: 'pending' | 'started' | 'finished' | 'canceled';
}

export type Axis = 'horizontal' | 'vertical';


export class TouchpadSwipeGesture extends EventEmitter<{
    'begin': [TouchpadSwipeGestureState],
    'update': [TouchpadSwipeGestureState],
    'end': [TouchpadSwipeGestureState],
}> {
    private readonly _actor = new Ref<Clutter.Actor>();
    private readonly _allowedAxis: Axis | null;
    private _state: TouchpadSwipeGestureState | null = null;
    private _consecutiveDelta: number = 0;
    private _grabHelper: GrabHelper;

    constructor(actor: Clutter.Actor, props?: {
        axis?: Axis,
    }) {
        super();

        this._actor.set(actor);
        this._grabHelper = new GrabHelper(this._actor.current!);
        this._allowedAxis = props?.axis ?? null;

        // @ts-ignore: type hints for `connectObject` missing
        this._actor.current!.connectObject('scroll-event', this._onScrollEvent.bind(this), this)
    }

    private _onScrollEvent(_: Clutter.Actor, event: Clutter.Event) {
        if (event.get_scroll_direction() !== Clutter.ScrollDirection.SMOOTH)
            return Clutter.EVENT_PROPAGATE;

        // Only touchpad/finger scrolling has a meaningful "stop"
        if (event.get_scroll_source() !== Clutter.ScrollSource.FINGER &&
            event.get_source_device().get_device_type() !== Clutter.InputDeviceType.TOUCHPAD_DEVICE)
            return Clutter.EVENT_PROPAGATE;

        // Reject swipes on the wrong axis, if an allowed axis is set:
        if (this._state !== null &&
            this._state?.state !== 'pending' &&
            this._allowedAxis !== null &&
            this._state?.axis !== this._allowedAxis) {

            if (event.get_scroll_finish_flags() !== Clutter.ScrollFinishFlags.NONE)
                this._resetState();

            this._grabHelper.ungrab({ actor: this._actor.current! });

            return Clutter.EVENT_PROPAGATE;
        }

        const [dx, dy] = event.get_scroll_delta();
        const flags = event.get_scroll_finish_flags();

        // Potential gesture begin:
        if (this._state === null) {
            this._state = {
                deltaX: dx,
                deltaY: dy,
                totalDeltaX: dx,
                totalDeltaY: dy,
                axis: null,
                state: 'pending',
            };
        }

        // Gesture end:
        if (flags !== Clutter.ScrollFinishFlags.NONE) {
            const totalDelta = this._state?.axis === 'horizontal' ? this._state.totalDeltaX : this._state.totalDeltaY;

            if (this._isSwipeCanceled(totalDelta, this._consecutiveDelta)) {
                this._state = { ...this._state, state: 'canceled' };
            } else {
                this._state = { ...this._state, state: 'finished' };
            }

            this._grabHelper.ungrab({actor: this._actor.current!});

            this.emit('end', this._state);

            this._resetState();

            return Clutter.EVENT_STOP;
        }

        const newState = {
            ...this._state,
            deltaX: dx,
            deltaY: dy,
            totalDeltaX: this._state.totalDeltaX + dx,
            totalDeltaY: this._state.totalDeltaY + dy,
        }

        // Gesture begin:
        if (this._state.state === 'pending' && Math.hypot(newState.totalDeltaX, newState.totalDeltaY) > MIN_DIST) {
            newState.state = 'started';
            newState.axis = Math.abs(newState.totalDeltaX) > Math.abs(newState.totalDeltaY)
                ? 'horizontal'
                : 'vertical';

            if (this._allowedAxis === null || newState.axis === this._allowedAxis) {
                this._grabHelper.grab({ actor: this._actor.current!, focus: false });

                // [GrabHelper] sets keyboard focus, resulting in a temporary blue border; we just
                // remove the 'focus' pseudo cass to reduce visual noise:
                (this._actor.current! as St.Widget).remove_style_pseudo_class("focus");

                this.emit('begin', newState);
            }

        // Gesture update:
        } else if (this._state.state === 'started') {
            this._updateConsecutiveDelta(dx, dy);
            this.emit('update', newState);
        }

        this._state = newState;

        return Clutter.EVENT_STOP;
    }

    private _isSwipeCanceled(totalDelta: number, consecutiveDelta: number) {
        return Math.sign(consecutiveDelta) !== Math.sign(totalDelta) && Math.abs(consecutiveDelta) >= MIN_DIST;
    }

    private _updateConsecutiveDelta(dx: number, dy: number) {
        if (!this._state?.axis)
            return;

        const d = this._state?.axis === 'horizontal' ? dx : dy;

        if (Math.sign(this._consecutiveDelta) === Math.sign(d)) {
            this._consecutiveDelta += d;
        } else {
            this._consecutiveDelta = d;
        }
    }

    private _resetState() {
        this._state = null;
        this._consecutiveDelta = 0;
    }

    destroy() {
        this._actor.applyAndDispose(actor => {
            this._grabHelper.ungrab({ actor });

            // @ts-ignore: type hints for `disconnectObject` missing
            actor.disconnectObject(this);
        });
    }
}
