// Passen Seite und Redmine zusammen? Nach einer Aktualisierung des Plugins läuft in einem offenen Tab noch das Skript der
// alten Fassung; es kennt die Verträge der neuen nicht. Der Server nennt in jedem Stand seine Fassung (version).
//
// createVersionCheck({ state, notice, bundle, reloadPage }) →
//   checkVersion()   vergleicht den Stand, den die Karte hat, mit dem Skript. Weichen sie ab oder nennt der Stand keine
//                    Fassung (ein älterer Server), sagt ein Hinweis es – einmal, bis die Person ihn schließt oder neu lädt.
//                    Solange die Karte gesperrt ist (ein Entwurf wartet auf eine Entscheidung), kommt er noch nicht:
//                    Zuerst ist darüber zu entscheiden, und auf schmalen Karten verdeckte einer den anderen.
// state (nur lesen): controller
// bundle: die Fassung des Skripts (src/version.js); null, wenn es nicht als Bündel läuft. reloadPage(): siehe app/saving.js.
import { t } from '../i18n.js';

export function createVersionCheck({ state, notice, bundle, reloadPage }) {
  let told = false;

  function checkVersion() {
    const server = state.controller?.payload.version ?? null;
    if (told || !bundle || !state.controller || state.controller.locked || server === bundle) return;
    told = true;
    notice.show('version', server ? t('version_other', { server, page: bundle }) : t('version_older', { page: bundle }), 'info', {
      actions: [{ name: 'reload', label: t('version_reload'), onClick: () => reloadPage() }], closable: true, rank: -1,
    });
  }

  return { checkVersion };
}
