import {CancellablePromise, Delay} from "./delay";

export function debounce<T extends (...args: any[]) => R, R>(func: T, delay_ms: number): (...args: Parameters<T>) => Promise<R> {
    let d: CancellablePromise<boolean> | null = null;

    return async (...args: Parameters<T>): Promise<R> => {
        d?.cancel();
        d = Delay.ms(delay_ms);
        const _ = await d;
        return func(...args);
    };
}
