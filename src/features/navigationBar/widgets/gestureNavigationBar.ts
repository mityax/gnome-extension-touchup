import St from "gi://St";
import Clutter from "gi://Clutter";
import {IntervalRunner} from "$src/utils/intervalRunner";
import {clamp} from "$src/utils/utils";
import Shell from "gi://Shell";
import * as Main from "resource:///org/gnome/shell/ui/main.js";
import {calculateLuminance} from "$src/utils/colors";
import BaseNavigationBar from "$src/features/navigationBar/widgets/baseNavigationBar";
import * as Widgets from "$src/utils/ui/widgets";
import {GestureRecognizer, GestureState} from "$src/utils/gestures/gestureRecognizer";
import {Monitor} from "resource:///org/gnome/shell/ui/layout.js";
import GObject from "gi://GObject";
import Mtk from "gi://Mtk";
import {settings} from "$src/settings";
import GLib from "gi://GLib";
import Cogl from "gi://Cogl";
import {SmoothNavigationGestureController} from "$src/utils/gestures/smoothNavigationGestureController";
import EventEmitter from "$src/utils/eventEmitter";


/**
 * Area reserved on the left side of the navbar in which a swipe up opens the OSK,
 * in logical pixels
 */
const LEFT_EDGE_OFFSET = 100;

/**
 * The full height of the navigation bar (not just the pill),
 * in logical pixels
 */
const NAV_BAR_HEIGHT = 22;


export default class GestureNavigationBar extends BaseNavigationBar<_EventPassthroughActor> {
    declare private pill: St.Bin;
    private styleClassUpdateInterval: IntervalRunner;
    private _isWindowNearAndNotOnSystemChrome: boolean = false;
    readonly gestureManager: NavigationBarGestureManager;

    constructor(props: {reserveSpace: boolean, invisibleMode: boolean}) {
        super({ reserveSpace: props.reserveSpace });

        this.styleClassUpdateInterval = new IntervalRunner(500, this.updateStyleClasses.bind(this));
        this.gestureManager = new NavigationBarGestureManager({
            edgeThreshold: this.computeHeight(),
        });

        this.setInvisibleMode(props.invisibleMode);

        this.connect('notify::visible', _ => this._updateStyleClassIntervalEnabled());
        this.connect('notify::reserve-space', _ => {
            this._updateStyleClassIntervalEnabled();
            void this.updateStyleClasses();
        });
    }

    protected _buildActor(): _EventPassthroughActor {
        return new _EventPassthroughActor({
            name: 'touchup-navbar',
            styleClass: 'touchup-navbar touchup-navbar--transparent bottom-panel',
            reactive: true,
            trackHover: true,
            canFocus: true,
            layoutManager: new Clutter.BinLayout(),
            notifyMapped: () => {
                this.gestureManager.setEnabled(this.actor.mapped);

                if (this.actor.mapped) {
                    this.styleClassUpdateInterval.scheduleOnce();
                }
            },
            child: this.pill = new Widgets.Bin({  // the navigation bars pill:
                name: 'touchup-navbar__pill',
                styleClass: 'touchup-navbar__pill',
                yAlign: Clutter.ActorAlign.CENTER,
                xAlign: Clutter.ActorAlign.CENTER,
            }),
        });
    }

    protected onUpdateToSurrounding(surrounding: {isWindowNear: boolean, isInOverview: boolean, isKeyboardOpen: boolean}): void {
        this._isWindowNearAndNotOnSystemChrome =
            surrounding.isWindowNear && !(surrounding.isInOverview || surrounding.isKeyboardOpen);

        if (!this.reserveSpace) {
            let newInterval = surrounding.isInOverview || !surrounding.isWindowNear ? 3000 : 500;
            // if a window is moved onto/away from the navigation bar or overview/keyboard is toggled, schedule
            // update soonish:
            this.styleClassUpdateInterval.scheduleOnce(250);
            this.styleClassUpdateInterval.setInterval(newInterval);

            // If any window is near, notify the actor to passthrough events **only** in the region of the focused
            // window (to avoid focus change on navigation gestures while also allowing interaction with the focused
            // window if it is behind the navigation bar):
            this.actor.passthroughRect = surrounding.isWindowNear
                    ? global.display.get_focus_window()?.get_frame_rect()
                    : null;
        } else {
            void this.updateStyleClasses();
        }
    }

    protected computeHeight() {
        const sf = St.ThemeContext.get_for_stage(global.stage as Clutter.Stage).scaleFactor;

        return NAV_BAR_HEIGHT * sf;
    }

    protected computePillSize() {
        const sf = St.ThemeContext.get_for_stage(global.stage as Clutter.Stage).scaleFactor;

        return {
            width: clamp(this.monitor.width * 0.25, 70 * sf, 330 * sf),
            height: Math.floor(Math.min(this.computeHeight() * 0.8, 6 * sf, this.computeHeight() - 2)),
        };
    }

    protected onBeforeReallocate() {
        this.actor.set_height(this.isInInvisibleMode ? 0 : this.computeHeight());

        this.pill.set_size(this.computePillSize().width, this.computePillSize().height);

        this.gestureManager.setEdgeThreshold(this.computeHeight());
    }

    setMonitor(monitorIndex: number) {
        super.setMonitor(monitorIndex);
        this.gestureManager.setMonitor(monitorIndex);
    }

    private updateStyleClasses() {
        if (this.reserveSpace && this._isWindowNearAndNotOnSystemChrome) {
            // Make navbar opaque (black or white, based on shell theme brightness):
            this.actor.remove_style_class_name('touchup-navbar--transparent');
            this.pill.remove_style_class_name('touchup-navbar__pill--dark');
        } else {
            // Make navbar transparent:
            this.actor.add_style_class_name('touchup-navbar--transparent');

            // Adjust pill brightness:
            this.findBestPillBrightness().then(brightness => {
                // Avoid doing anything in case the callback has been stopped during the time
                // `findBestPillBrightness` was running:
                if (!this.styleClassUpdateInterval.enabled) return;

                if (brightness == 'dark') {
                    this.pill.add_style_class_name('touchup-navbar__pill--dark')
                } else {
                    this.pill.remove_style_class_name('touchup-navbar__pill--dark')
                }
            });
        }
    }

    /**
     * Find the best pill brightness by analyzing what's on the screen behind the pill
     */
    private findBestPillBrightness(): Promise<'dark' | 'light'> {
        return new Promise<'dark' | 'light'>((resolve) => {
            // Capture the pill's surrounding in a GLib idle task, to prevent it from running in bad scenarios.
            //
            // Example: While the screen is being rotated by the Shell, this can cause Shell crashes (e.g. because
            // it could result in capturing a screenshot outside the screens dimensions). In JS, we don't have
            // precise enough control over what runs when to ensure this in another way.
            // @ts-ignore
            GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {  // TODO: Migrate to GLib.idle_add_once when dropping v49 support
                if (!this.styleClassUpdateInterval.enabled)  // if the interval/extension is disabled, cancel idle directly
                    return GLib.SOURCE_REMOVE;

                let rect = this.pill.get_transformed_extents();

                // Get the color at one pixel centered above the navigation bar using Shell.Screenshot:
                // Notice: See the bottom of this file for other (non-working) approaches.
                new Shell.Screenshot()
                    .pick_color(rect.get_center().x, rect.get_y() - 2)
                    .then((res) => {
                        const color = (res as unknown as [Cogl.Color, any])[0];
                        const luminance = calculateLuminance(color.red, color.green, color.blue);
                        resolve(luminance > 0.5 ? 'dark' : 'light');
                    });

                return GLib.SOURCE_REMOVE;
            });
        });
    }

    private _updateStyleClassIntervalEnabled() {
        this.styleClassUpdateInterval.setEnabled(this.isVisible && !this.reserveSpace);
    }

    /**
     * In invisible mode, the navigation bars height and opacity are set to 0; this is because
     * we cannot use the `visible` property since this would infer with the Shell's own handling
     * of that (in `Main.layoutManager.addTopChrome`)
     */
    setInvisibleMode(invisible: boolean) {
        // We use opacity here instead of the actors `visible` property since [LayoutManager.addTopChrome] uses the
        // `visible` property itself which would interfere with this.
        this.actor.opacity = invisible ? 0 : 255;

        // Reallocate, to adjust the navbar height to invisible mode:
        this.reallocate();
    }

    get isInInvisibleMode() {
        return this.actor.opacity === 0;
    }

    destroy() {
        this.styleClassUpdateInterval.stop();
        this.gestureManager.destroy();
        super.destroy();
    }
}


class NavigationBarGestureManager extends EventEmitter<{
    'gesture-started': [GestureState],
    'gesture-progress': [GestureState],
    'gesture-ended': [GestureState],
    'navigation-started': [],
}> {
    readonly gesture: Clutter.PanGesture;
    private _recognizer: GestureRecognizer;

    private _navigationGestureController: SmoothNavigationGestureController;

    /**
     * This virtual input device is used to emulate touch events in click-through-navbar scenarios.
     */
    private readonly _scaleFactor: number;

    private _hasStarted: boolean = false;
    private _isKeyboardGesture: boolean = false;
    private _isSubthresholdGesture: boolean = false;
    private _edgeThreshold: number;
    private readonly _gestureSignalId: number;  // notice: only for shexli
    private _swipeUpThreshold: number = 0;

    constructor(props: {monitor?: Monitor, edgeThreshold: number}) {
        super();

        this._scaleFactor = St.ThemeContext.get_for_stage(global.stage as Clutter.Stage).scaleFactor;
        this._edgeThreshold = props.edgeThreshold;

        // The controller used to actually perform the navigation gestures:
        this._navigationGestureController = new SmoothNavigationGestureController();

        // Our [GestureRecognizer] to interpret the gestures:
        this._recognizer = new GestureRecognizer({
            onGestureProgress: state => this._onGestureProgress(state),
            onGestureCompleted: state => this._onGestureCompleted(state),
            onGestureCanceled: _ => this._onGestureCanceled(),
        });

        // Action that listens to appropriate events on the stage:
        this.gesture = this._recognizer.createPanGesture();

        this._gestureSignalId = this.gesture.connect('should-handle-sequence', (_: any, e: Clutter.Event) =>
            this._shouldHandleSequence(e));

        global.stage.add_action_full('touchup-navigation-bar', Clutter.EventPhase.CAPTURE, this.gesture);
    }

    setMonitor(monitorIndex: number) {
        this._navigationGestureController.monitorIndex = monitorIndex;
    }

    setEdgeThreshold(edgeThreshold: number) {
        this._edgeThreshold = edgeThreshold;
    }

    /**
     * Swipe-up recognition will only start if the swiped distance exceeds this threshold.
     *
     * If a swipe-up occurs that does not exceed the threshold, the `subthreshold-motion`
     * signal is emitted.
     *
     * @param threshold Swipe-up min distance, in physical pixels
     */
    setSwipeUpThreshold(threshold: number) {
        this._swipeUpThreshold = threshold;
    }

    setEnabled(enabled: boolean) {
        this.gesture.enabled = enabled;
    }

    private _getMonitorRect(x: number, y: number): Mtk.Rectangle {
        const rect = new Mtk.Rectangle({ x: x - 1, y: y - 1, width: 1, height: 1 });
        const monitorIndex = global.display.get_monitor_index_for_rect(rect);

        return global.display.get_monitor_geometry(monitorIndex);
    }

    private _shouldHandleSequence(event: Clutter.Event): boolean {
        // If we're already during a gesture, capture all other events too to prevent other interactions:
        if (this.gesture.state === Clutter.GestureState.RECOGNIZING) {
            return true;
        }

        // If we're not yet during a gesture, only capture sequences that start on the navigation bar area:
        const [x, y] = event.get_coords();
        const monitorRect = this._getMonitorRect(x, y);

        return y > monitorRect.y + monitorRect.height - this._edgeThreshold;
    }

    private _onGestureProgress(state: GestureState) {
        if (!this._hasStarted) {
            this._startGestures(state);
        }

        if (this._isKeyboardGesture) {
            Main.keyboard._keyboard.gestureProgress(-state.totalMotionDelta.y);
            return;
        }

        const finalDirection = state.firstMotionDirection?.direction;
        const highestPoint = state.events.reduce((prev, curr) => prev.y < curr.y ? prev : curr);
        const maxYDist = state.events[0].y - highestPoint.y;

        if (maxYDist > this._swipeUpThreshold || (finalDirection && finalDirection !== 'up')) {
            const baseDistFactor = settings.navigationBar.gesturesBaseDistFactor.get() / 10.0;
            const d = state.totalMotionDelta;
            this._navigationGestureController.gestureProgress(
                (-d.y - this._swipeUpThreshold) / (this._navigationGestureController.overviewBaseDist * baseDistFactor),
                -d.x / (this._navigationGestureController.workspaceBaseDist * 0.62)
            );

            if (this._isSubthresholdGesture) {
                this.emit('navigation-started');
                this._isSubthresholdGesture = false;
            }
        }

        this.emit('gesture-progress', state);
    }

    private _startGestures(state: GestureState) {
        this._hasStarted = true;
        this._isKeyboardGesture = false;
        this._isSubthresholdGesture = true;

        if (Main.keyboard.visible) {
            // Close the keyboard if it's visible:
            Main.keyboard._keyboard
                ? Main.keyboard._keyboard.close(true)  // immediate = true
                : Main.keyboard.close();

        } else if (Main.keyboard._keyboard
            && state.firstMotionDirection?.axis === 'vertical') {

            const monitorRect = this._getMonitorRect(state.pressCoordinates.x, state.pressCoordinates.y);
            if (state.pressCoordinates.x < monitorRect.x + LEFT_EDGE_OFFSET * this._scaleFactor) {
                this._isKeyboardGesture = true;
            }
        }

        if (!this._isKeyboardGesture) {
            this._navigationGestureController.gestureBegin();
        }

        this.emit('gesture-started', this._recognizer.currentState);
    }

    private _onGestureCompleted(state: GestureState) {
        const lastMotion = state.lastMotionDirection;
        const direction = lastMotion?.direction ?? null;

        if (lastMotion === null) {
            this._navigationGestureController.gestureCancel();
        } else if (this._isKeyboardGesture) {
            if (direction === 'up') {
                Main.keyboard._keyboard?.gestureActivate();
            } else {
                Main.keyboard._keyboard?.gestureCancel();
            }
        } else {
            if (lastMotion?.axis === 'vertical' && -state.totalMotionDelta.y < this._swipeUpThreshold) {
                this._navigationGestureController.gestureCancel();
            } else {
                this._navigationGestureController.gestureEnd(direction);
            }
        }

        this.emit('gesture-ended', state);

        this._hasStarted = false;
    }

    private _onGestureCanceled() {
        Main.keyboard._keyboard?.gestureCancel();
        this._navigationGestureController.gestureCancel();

        this.emit('gesture-ended', this._recognizer.currentState);

        this._hasStarted = false;
    }

    destroy() {
        global.stage.remove_action(this.gesture);
        this.gesture.disconnect(this._gestureSignalId);  // notice: only for shexli, disconnect is not needed (no class-external references to gesture, gesture is removed from the stage on disabling)
        this._navigationGestureController.destroy();
    }
}


/**
 * An actor that is invisible to events, i.e. passes them through to any actors below, in the given
 * [passthroughRegion] while intercepting all events outside of it.
 *
 * If [passthroughRegion] is set to `null`, the actor intercepts all events as usual.
 */
class _EventPassthroughActor extends Widgets.Bin {
    static {
        GObject.registerClass(this);
    }

    private _passthroughRect: Mtk.Rectangle | null = null;

    get passthroughRect(): Mtk.Rectangle | null {
        return this._passthroughRect;
    }

    set passthroughRect(value: Mtk.Rectangle | null) {
        this._passthroughRect = value;
    }

    vfunc_pick(pick_context: Clutter.PickContext) {
        if (!this.should_pick(pick_context))
            return;

        // If there's no rect to pass events through in, resort to default behavior (intercept all events on
        // this actor):
        if (!this._passthroughRect) {
            super.vfunc_pick(pick_context);
            return;
        }

        const actorFrame = Mtk.Rectangle.from_graphene_rect(
            this.get_transformed_extents(),
            Mtk.RoundingStrategy.ROUND,
        );
        const [doesIntersect, intersect] = this._passthroughRect.intersect(actorFrame);

        // If the passthrough rect overlaps with this actor, construct rectangles to pick such that all events outside
        // the passthrough rect are intercepted:
        if (doesIntersect) {
            const leftRect = new Clutter.ActorBox({
                x1: 0,
                y1: 0,
                x2: Math.max(0, intersect.x - actorFrame.x),
                y2: actorFrame.height,
            });
            const bottomRect = new Clutter.ActorBox({
                x1: intersect.x - actorFrame.x,
                y1: intersect.height,
                x2: intersect.x - actorFrame.x + intersect.width,
                y2: actorFrame.height,
            });
            const rightRect = new Clutter.ActorBox({
                x1: (intersect.x - actorFrame.x) + intersect.width,
                y1: 0,
                x2: actorFrame.width,
                y2: actorFrame.height,
            });

            this.pick_box(pick_context, leftRect);
            this.pick_box(pick_context, bottomRect);
            this.pick_box(pick_context, rightRect);

        // If there is no overlap, resort to default behavior again:
        } else {
            super.vfunc_pick(pick_context);
        }
    }
}


DEBUG:
    // ==== Previous attempts to calculate pill surrounding brightness ===
    // const shooter = new Shell.Screenshot();

    // @ts-ignore (TS doesn't understand Gio._promisify(...) - see top of file)
    // const [content]: [Clutter.TextureContent] = await shooter.screenshot_stage_to_content();
    // const wholeScreenTexture = content.get_texture();

    // An area surrounding the pill to use for brightness analysis:
    // const area = {
    //     x: this.pill.x - 20 * this.scaleFactor,
    //     y: this.y,
    //     w: this.pill.width + 40 * this.scaleFactor,
    //     h: this.height,
    // };
    // const verticalPadding = (area.h - this.pill.height) / 2;

    // High-level attempt (works but has memory leak - at least since GNOME Shell 46, maybe before too):
    // const stream = Gio.MemoryOutputStream.new_resizable();
    // // @ts-ignore (ts doesn't understand Gio._promisify())
    // // noinspection JSVoidFunctionReturnValueUsed
    // const pixbuf: GdkPixbuf.Pixbuf = await Shell.Screenshot.composite_to_stream(  // takes around 4-14ms, most of the time 7ms
    //     wholeScreenTexture, area.x, area.y, area.w, area.h,
    //     this.scaleFactor, null, 0, 0, 1, stream
    // );
    // stream.close(null);
    // //  -- memory leak is above this line --
    // const avgColor = calculateAverageColor(pixbuf.get_pixels(), pixbuf.width, [
    //    {x: 0, y: 0, width: pixbuf.width, height: verticalPadding},  // above pill
    //     {x: 0, y: verticalPadding + this.pill.height, width: pixbuf.width, height: verticalPadding}  // below pill
    // ]);
    // const luminance = calculateLuminance(...avgColor);
    // // Save pxibuf as png image to tempdir to inspect:
    // // pixbuf.savev(`/tmp/pxibuf-1-${avgColor}-${luminance}.png`, 'png', null, null);

    // Low-level api attempt (not working; missing introspection annotations for `Cogl.SubTexture.get_data`):
    // try {
    //     const ctx = Clutter.get_default_backend().get_cogl_context();
    //     const subtex = Cogl.SubTexture.new(ctx, wholeScreenTexture, area.x, area.y, area.w, area.h);
    //     //const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, subtex.get_width(), subtex.get_height());
    //
    //     if (subtex) {
    //         //const size = subtex.get_data(PixelFormat.ARGB_8888, 0, null);
    //         //const buf = new Uint8Array(size);
    //         let [buf, size] = subtex.get_data(PixelFormat.ARGB_8888, 0);
    //
    //         logger.debug("Buf length: ", buf.length, " - max: ", Math.max(...buf.values()));
    //     } else {
    //         logger.debug("Subtex is null");
    //     }
    // } catch (e) {
    //     logger.debug("Error in updatePillBrightness: ", e);
    // }

    // Mid-level attempt (not working; missing introspection annotations for `Cogl.Framebuffer.read_pixels`):
    // const ctx = Clutter.get_default_backend().get_cogl_context();
    // const subtex = Cogl.SubTexture.new(ctx, wholeScreenTexture, area.x, area.y, area.w, area.h);
    // logger.debug("subtex: ", subtex);
    // if (subtex) {
    //     /*(global.stage as Clutter.Stage).paint_to_buffer(
    //         new Mtk.Rectangle({x: area.x, y: area.y, width: area.w, height: area.h}),
    //         1,
    //         buf,
    //         0,
    //         PixelFormat.ARGB_8888,
    //         PaintFlag.NO_CURSORS,
    //     );*/
    //     /*
    //     const tex = Cogl.Texture2D.new_with_size(ctx, area.w, area.h);
    //     const fb = Cogl.Offscreen.new_with_texture(tex);
    //     global.stage.paint_to_framebuffer(
    //         fb,
    //         new Mtk.Rectangle({x: area.x, y: area.y, width: area.w, height: area.h}),
    //         1,
    //         PaintFlag.NO_CURSORS,
    //     );
    //     const buffer: Uint8Array = fb.read_pixels(0, 0, area.w, area.h, PixelFormat.ARGB_8888);
    //     */
    // }
    //
    //
    //
    // Individual pixel approach but multiplied:
    // final results = await Promise.all([
    //     // Notice: Fetching multiple pixel colors this way concurrently has very bad performance:
    //     shooter.pick_color(rect.get_x() + rect.get_width() * 0.5, rect.get_y() - 2),
    //     shooter.pick_color(rect.get_x() + rect.get_width() * 0.4, rect.get_y() + rect.get_height() + 3),
    // ]);
    // const colors = results.map(c => c[0]);
    //
    // // Calculate the luminance of the average RGB values:
    // let luminance = calculateLuminance(
    //     colors.reduce((a, b) => a + b.red, 0) / colors.length,
    //     colors.reduce((a, b) => a + b.green, 0) / colors.length,
    //     colors.reduce((a, b) => a + b.blue, 0) / colors.length
    // );
    //
    // return luminance > 0.5 ? 'dark' : 'light';

    void 0;
