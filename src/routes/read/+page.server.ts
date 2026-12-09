import { error } from '@sveltejs/kit';
import { getAllMessages, getWelcomeMessage } from '#lib/server/getLedgerEntries.js';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async () => {
    try {
        return {
            messages: await getAllMessages(),
            welcomeMessage: await getWelcomeMessage(),
        };
    } catch (err: unknown) {
        console.error(err);
        error(500, 'Sorry, something went wrong reading the guestbook. Please try again later.');
    }
};
