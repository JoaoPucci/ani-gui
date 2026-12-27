"use strict";

// The main process's own user-visible text.
//
// Nearly everything the user reads is the renderer's and goes through
// Paraglide. The main process shows two dialogs itself, at moments
// the renderer cannot: a boot that failed before a page existed, and
// the prompt on a quit with downloads running, which has to be
// synchronous for the close to be preventable. It cannot reach the
// renderer's compiled messages from there, so it carries this table:
// one entry per locale the app ships, the same keys in each.
// lib/main-messages.test.cjs holds the list to the renderer's
// (frontend/project.inlang/settings.json), so adding a locale there
// turns this red until it is added here.
//
// The table is those two dialogs, the launch splash's own words
// (lib/splash-progress.cjs): the line it shows when a step of the boot
// stalls, its stuck state's line and actions (lib/splash-stuck.cjs),
// and the name it carries for assistive technology, and the pages the
// OAuth callback server answers the browser with after a sign-in
// (lib/oauth-pages.cjs). No more.

const BASE_LOCALE = "en";

// What each locale says, as its translator wrote it. Read through
// MESSAGES below, never directly.
const TRANSLATIONS = {
  en: {
    bootFailed: "ani-gui could not start",
    bootFailedDetail: (reason) =>
      `The app ran into a problem while starting and has to close.\n\nDetails: ${reason}`,
    close: "Close",
    downloadsTitle: "Unfinished downloads",
    // Unfinished, not in progress: the count takes in downloads still
    // queued, which a quit loses as much as a running one.
    downloadsInProgress: (count) =>
      count === 1 ? "1 download not finished." : `${count} downloads not finished.`,
    downloadsQuitDetail: "They will be cancelled if you quit. Continue?",
    cancel: "Cancel",
    quitAnyway: "Quit anyway",
    // The splash's line under its progress rail, while a step stalls.
    splashStartingUp: "Starting up…",
    // While the flags step stalls the app waits on the network, for the
    // fetch's two-second cap; a backend slow to answer at all holds it
    // longer (lib/launch-flags.cjs), until the stuck line replaces this
    // one. What it starts with is not decided yet (the file if it lands
    // in time, else the saved copy or the defaults), so the line says
    // only that the start goes ahead.
    splashNetworkSlow: "Network is slow — starting in a moment…",
    // The splash's stuck state: the first page has not rendered 15 s
    // after the splash appeared. One short sentence, and two actions.
    splashStuck: "Taking longer than usual to start.",
    splashRestart: "Restart",
    splashQuit: "Quit",
    // The splash's name for assistive technology.
    splashStarting: "ani-gui is starting",
    // The pages the browser shows after a sign-in (lib/oauth-pages.cjs).
    oauthConnectedTitle: "Connected to ani-gui",
    oauthConnectedBody: "You can close this tab and return to the app.",
    oauthFailedTitle: "Connection failed",
    oauthFailedBody: "The sign-in was declined or returned an error. Close this tab and try again from ani-gui.",
  },
  "pt-BR": {
    bootFailed: "Não foi possível iniciar o ani-gui",
    bootFailedDetail: (reason) =>
      `O aplicativo encontrou um problema ao iniciar e precisa ser fechado.\n\nDetalhes: ${reason}`,
    close: "Fechar",
    downloadsTitle: "Downloads não concluídos",
    downloadsInProgress: (count) =>
      count === 1 ? "1 download não concluído." : `${count} downloads não concluídos.`,
    downloadsQuitDetail: "Eles serão cancelados se você sair. Continuar?",
    cancel: "Cancelar",
    quitAnyway: "Sair mesmo assim",
    // The splash's line under its progress rail, while a step stalls.
    splashStartingUp: "Iniciando…",
    splashNetworkSlow: "A conexão está lenta — iniciando em instantes…",
    splashStuck: "Está demorando mais que o normal.",
    splashRestart: "Reiniciar",
    splashQuit: "Sair",
    splashStarting: "O ani-gui está iniciando",
    // The pages the browser shows after a sign-in (lib/oauth-pages.cjs).
    oauthConnectedTitle: "Conectado ao ani-gui",
    oauthConnectedBody: "Pode fechar esta aba e voltar ao app.",
    oauthFailedTitle: "A conexão falhou",
    oauthFailedBody: "O login foi recusado ou deu erro. Feche esta aba e tente de novo no ani-gui.",
  },
  "es-419": {
    bootFailed: "No se pudo iniciar ani-gui",
    bootFailedDetail: (reason) =>
      `La aplicación tuvo un problema al iniciar y debe cerrarse.\n\nDetalles: ${reason}`,
    close: "Cerrar",
    downloadsTitle: "Descargas sin terminar",
    downloadsInProgress: (count) =>
      count === 1 ? "1 descarga sin terminar." : `${count} descargas sin terminar.`,
    downloadsQuitDetail: "Se cancelarán si sales. ¿Continuar?",
    cancel: "Cancelar",
    quitAnyway: "Salir de todos modos",
    // The splash's line under its progress rail, while a step stalls.
    splashStartingUp: "Iniciando…",
    splashNetworkSlow: "La conexión está lenta — iniciando en un momento…",
    splashStuck: "Está tardando más de lo normal.",
    splashRestart: "Reiniciar",
    splashQuit: "Salir",
    splashStarting: "ani-gui se está iniciando",
    // The pages the browser shows after a sign-in (lib/oauth-pages.cjs).
    oauthConnectedTitle: "Conectado a ani-gui",
    oauthConnectedBody: "Puedes cerrar esta pestaña y volver a la app.",
    oauthFailedTitle: "No se pudo conectar",
    oauthFailedBody: "El inicio de sesión fue rechazado o dio un error. Cierra esta pestaña e inténtalo de nuevo desde ani-gui.",
  },
  ru: {
    bootFailed: "Не удалось запустить ani-gui",
    bootFailedDetail: (reason) =>
      `При запуске приложения возникла проблема, и оно будет закрыто.\n\nПодробности: ${reason}`,
    close: "Закрыть",
    downloadsTitle: "Незавершённые загрузки",
    // Counted after a colon, so the noun keeps one form for any
    // number; Russian would otherwise need three.
    downloadsInProgress: (count) => `Незавершённых загрузок: ${count}.`,
    downloadsQuitDetail: "При выходе они будут отменены. Продолжить?",
    cancel: "Отмена",
    quitAnyway: "Всё равно выйти",
    // The splash's line under its progress rail, while a step stalls.
    splashStartingUp: "Запуск…",
    splashNetworkSlow: "Сеть работает медленно — запуск через мгновение…",
    splashStuck: "Запуск идёт дольше обычного.",
    splashRestart: "Перезапустить",
    splashQuit: "Выйти",
    splashStarting: "ani-gui запускается",
    // The pages the browser shows after a sign-in (lib/oauth-pages.cjs).
    oauthConnectedTitle: "Подключено к ani-gui",
    oauthConnectedBody: "Можно закрыть эту вкладку и вернуться в приложение.",
    oauthFailedTitle: "Не удалось подключиться",
    oauthFailedBody: "Вход отклонён или завершился ошибкой. Закройте эту вкладку и попробуйте снова в ani-gui.",
  },
};

/**
 * Each table laid over the `base` locale's, so that a message a
 * locale lacks reads as the base locale's text rather than as
 * `undefined`.
 *
 * The tests keep the shipped tables complete; this is what makes the
 * lookup safe without them. Its callers index it blind, and the quit
 * prompt does so after the close has already been prevented — a
 * missing key there would throw and leave a window that no longer
 * closes.
 */
function overBase(tables, base) {
  return Object.fromEntries(
    Object.entries(tables).map(([locale, table]) => [
      locale,
      { ...tables[base], ...table },
    ]),
  );
}

const MESSAGES = overBase(TRANSLATIONS, BASE_LOCALE);

const LOCALES = Object.keys(MESSAGES);

/** The shipped locale `tag` names, compared without regard to case. */
function shippedLocale(tag) {
  if (typeof tag !== "string" || tag === "") return undefined;
  const wanted = tag.toLowerCase();
  return LOCALES.find((locale) => locale.toLowerCase() === wanted);
}

/**
 * The locale the main process speaks in: the one the renderer comes
 * up in, by the renderer's own order.
 *
 *   1. `configured`, the locale saved in config.toml, when it is
 *      exactly a locale the app ships. The renderer applies it at
 *      boot (frontend/src/hooks.client.ts) and compares it as
 *      written, so a value in the wrong case falls through there and
 *      has to here.
 *   2. The system's languages, as the renderer sees them in
 *      `navigator.languages`: `appLocale` (Electron's
 *      `app.getLocale()`) first, then `preferred`
 *      (`app.getPreferredSystemLanguages()`). The first that matches
 *      a shipped locale by its full tag or, failing that, by its base
 *      language decides, compared without regard to case — Paraglide's
 *      `preferredLanguage` strategy. The application locale matters:
 *      it is Chromium's pick among the locales it ships, and it turns
 *      `es-MX` and every other Latin American Spanish into `es-419`,
 *      which nothing in the preferred list would match.
 *   3. The base locale.
 *
 * One thing the renderer consults is out of reach here: its own
 * localStorage, where Paraglide remembers the last locale it was
 * set to. config.toml is written whenever that changes, so the two
 * agree unless the file is edited by hand afterwards.
 */
function resolveLocale({ configured, appLocale, preferred } = {}) {
  if (LOCALES.includes(configured)) return configured;
  for (const tag of [appLocale, ...(preferred || [])]) {
    if (typeof tag !== "string") continue;
    const match = shippedLocale(tag) || shippedLocale(tag.split("-")[0]);
    if (match) return match;
  }
  return BASE_LOCALE;
}

/** The table for `locale`, or the base locale's when it has none. */
function messagesFor(locale) {
  return MESSAGES[shippedLocale(locale) || BASE_LOCALE];
}

module.exports = { LOCALES, TRANSLATIONS, messagesFor, overBase, resolveLocale, shippedLocale };
