import Gio from "gi://Gio";
import {logger} from "../../core/logging";
import GLib from "gi://GLib";


export const PAM_SERVICE = 'gdm-pin-unlock';


export interface PinBackend {
    getPamServiceName(): string;
    isAvailable(): Promise<boolean>;
    isEnabledForCurrentUser(): Promise<boolean>;
    isPinPrompt(question: string): boolean;
}

export class PinpamPinBackend implements PinBackend {
    getPamServiceName(): string {
        return PAM_SERVICE;
    }

    async isAvailable(): Promise<boolean> {
        try {
            // Check whether pinpam is set up in the PAM service configuration:
            const [, bytes] = GLib.file_get_contents(`/etc/pam.d/${this.getPamServiceName()}`);
            return /^\s*-?auth\s.*\blibpinpam\.so\b/m.test(new TextDecoder().decode(bytes));
        } catch {
            return false; // e.g. file not found
        }
    }

    async isEnabledForCurrentUser(): Promise<boolean> {
        const proc = Gio.Subprocess.new(['pinutil', 'status'], Gio.SubprocessFlags.STDOUT_PIPE);
        const [stdout] = await proc.communicate_utf8_async(null, null);

        // e.g. `{Ok: {used: 0, limit: 5}}`, `{Ok: null}` or `{Err: ...}`
        const {Ok, Err} = JSON.parse(stdout);

        if (Err) {
            logger.warn(`Caught pinutil error while checking status: ${JSON.stringify(Err)}`);
            return false;
        }

        return !!Ok; // && Ok.limit < Ok.used; - we only care whether a pin is provisioned for the current user; whether they're locked out is handled by PAM/GDM already
    }

    isPinPrompt(question: string): boolean {
        return /PIN.*:?$/.test(question.trim());
    }
}

