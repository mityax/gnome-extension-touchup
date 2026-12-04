import {execSync} from 'child_process';
import fs from 'fs';
import path from 'path';

/**
 * Compile all `.po` translation files in `poDir` into `.mo` catalogs under
 * `<outDir>/locale/<lang>/LC_MESSAGES/<domain>.mo` using `msgfmt`.
 *
 * @param {Object} options
 * @param {string} options.poDir - Directory containing `<lang>.po` files (relative to cwd).
 * @param {string} options.domain - Gettext domain name (matches `gettext-domain` in metadata.json).
 */
export default function compileTranslations({ poDir = 'po', domain }) {
    return {
        name: 'compile-translations',

        writeBundle(options) {
            const resolvedPoDir = path.resolve(process.cwd(), poDir);
            if (!fs.existsSync(resolvedPoDir)) {
                return;
            }

            const poFiles = fs.readdirSync(resolvedPoDir).filter(f => f.endsWith('.po'));
            if (poFiles.length === 0) {
                return;
            }

            try {
                execSync('command -v msgfmt', { stdio: 'ignore' });
            } catch {
                this.warn('⚠️  `msgfmt` not found in PATH; skipping translation compilation.');
                return;
            }

            const outputDir = options.dir || '.';

            for (const poFile of poFiles) {
                const lang = path.basename(poFile, '.po');
                const poPath = path.join(resolvedPoDir, poFile);
                const moDir = path.resolve(outputDir, 'locale', lang, 'LC_MESSAGES');
                const moPath = path.join(moDir, `${domain}.mo`);

                fs.mkdirSync(moDir, { recursive: true });

                try {
                    execSync(`msgfmt --check -o "${moPath}" "${poPath}"`);
                } catch (e) {
                    throw new Error(
                        `Compiling translation ${poFile} failed with exit code ${e.status}: ` +
                        `${e.stderr?.toString() ?? e.stdout?.toString()}`
                    );
                }
            }
        },
    };
}
