import { error } from '@sveltejs/kit';
import type { Result } from '@stellar/stellar-sdk/contract';
import type { Message } from 'ye-olde-guestbook';
import guestbook from '#lib/contracts/ye-olde-guestbook.js';

import type { PageServerLoad } from './$types';

// Message ids are `u32` values in the contract.
const MAX_MESSAGE_ID = 2 ** 32 - 1;

export const load: PageServerLoad = async ({ params }) => {
    // Anything that isn't a whole number in the `u32` range can't be a message
    // id, so there's no need to ask the network about it.
    const messageId = Number(params.id);
    if (!/^\d+$/.test(params.id) || messageId > MAX_MESSAGE_ID) {
        error(404, `"${params.id}" isn't a valid message id.`);
    }

    let result: Result<Message>;
    try {
        ({ result } = await guestbook.read_message({ message_id: messageId }));
    } catch (err: unknown) {
        // A network problem, or an unexpected failure in the contract.
        console.error(err);
        error(500, 'Sorry, something went wrong reading this message. Please try again later.');
    }

    // The only error `read_message` returns is `NoSuchMessage`.
    if (result.isErr()) {
        error(404, `There's no message with id ${messageId} in the guestbook.`);
    }

    return {
        id: params.id,
        message: result.unwrap(),
    };
};
