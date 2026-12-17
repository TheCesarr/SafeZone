import toast from './toast';
import { inviteLink } from './links';

/** Copies the invite link (site page that opens the app or offers the download). */
export function copyInvite(code) {
    if (!code) return;
    const link = inviteLink(code);
    Promise.resolve(navigator.clipboard?.writeText(link))
        .then(() => toast.success(`Davet linki kopyalandı (kod: ${code})`))
        .catch(() => toast.info(`Davet linki: ${link}`));
}
