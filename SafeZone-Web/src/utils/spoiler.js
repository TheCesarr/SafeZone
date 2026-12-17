/**
 * Spoilers: ||hidden text|| on one line. Shown blurred until clicked.
 * SPOILER_SPLIT has one capture group, so text.split() gives
 * [plain, spoiler, plain, spoiler, ...]: odd indexes are spoilers.
 */
export const SPOILER_SPLIT = /\|\|([^\n|](?:[^\n|]|\|(?!\|))*)\|\|/;

/** Text for places that can't hide it on click: notifications, reply previews, link embeds. */
export const hideSpoilers = (text) =>
    typeof text === 'string' ? text.replace(new RegExp(SPOILER_SPLIT.source, 'g'), '▒▒▒▒') : text;
