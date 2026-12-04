export type GettextFn = (msgid: string) => string;

let _gettext: GettextFn = (msgid: string) => msgid;

/**
 * Initialize the translation function used by `_()`.
 *
 * Called once during extension / preferences initialization with the
 * `Extension.gettext` or `ExtensionPreferences.gettext` implementation.
 * Before initialization (e.g. in tests), `_()` falls back to returning `msgid` unchanged.
 */
export function initGettext(gettextFn: GettextFn): void {
    _gettext = gettextFn;
}

/**
 * Translate a string using the extension's gettext domain.
 */
export function _(msgid: string): string {
    return _gettext(msgid);
}

/**
 * Mark a string for extraction by xgettext without translating it at definition time.
 * Use this for module-level constants evaluated before `initGettext()` is called,
 * and wrap the value with `_()` at render time.
 */
export function N_(msgid: string): string {
    return msgid;
}
