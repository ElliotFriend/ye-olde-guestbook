import { Error, Message } from './types.js';
import {
    Result,
    Spec,
    AssembledTransaction,
    Client as ContractClient,
    ClientOptions as ContractClientOptions,
    MethodOptions,
    ExternalExecutableRef,
} from '@stellar/stellar-sdk/contract';
import { Address } from '@stellar/stellar-sdk';

export interface Client {
    /**
     * Upgrade the contract's Wasm bytecode.
     *
     * # Arguments
     *
     * * `new_wasm_hash` - Hash identifier for the bytecode that should be
     * henceforth used by this contract. The bytecode must already be
     * installed and present on-chain.
     *
     * # Panics
     *
     * * If the Wasm bytecode is not already installed on-chain.
     */
    upgrade(
        args: { new_wasm_hash: Uint8Array },
        options?: MethodOptions,
    ): Promise<AssembledTransaction<Result<null, Error>>>;
    /**
     * Read the latest message to be sent to the guestbook.
     */
    read_latest(options?: MethodOptions): Promise<AssembledTransaction<Result<Message, Error>>>;
    /**
     * Edit a specified message in the guestbook.
     *
     * # Arguments
     *
     * * `message_id` - The ID number of the message to edit.
     * * `title` - The title or subject of the guestbook message.
     * * `text` - The body or contents of the guestbook message.
     *
     * # Panics
     *
     * * If both the `title` AND `text` arguments are empty or missing.
     * * If there is no authorization from the original message author.
     */
    edit_message(
        args: { message_id: number; title: string; text: string },
        options?: MethodOptions,
    ): Promise<AssembledTransaction<Result<null, Error>>>;
    /**
     * Read a specified message from the guestbook.
     *
     * # Arguments
     *
     * * `message_id` - The ID number of the message to retrieve.
     *
     * # Panics
     *
     * * If the message ID is not associated with a message.
     */
    read_message(
        args: { message_id: number },
        options?: MethodOptions,
    ): Promise<AssembledTransaction<Result<Message, Error>>>;
    /**
     * Write a message to the guestbook.
     *
     * # Arguments
     *
     * * `author` - The sender of the message.
     * * `title` - The title or subject of the guestbook message.
     * * `text` - The body or contents of the guestbook message.
     *
     * # Panics
     *
     * * If the `title` argument is empty or missing.
     * * If the `text` argument is empty or missing.
     */
    write_message(
        args: { author: string | Address; title: string; text: string },
        options?: MethodOptions,
    ): Promise<AssembledTransaction<Result<number, Error>>>;
    /**
     * Claim any donations that have been made to the guestbook contract.
     *
     * # Panics
     *
     * * If the contract is not holding any donations balance.
     */
    claim_donations(
        args: { token: string | Address },
        options?: MethodOptions,
    ): Promise<AssembledTransaction<Result<bigint, Error>>>;
}

export class Client extends ContractClient {
    constructor(public readonly options: ContractClientOptions) {
        super(
            new Spec([
                'AAAAAAAAARtVcGdyYWRlIHRoZSBjb250cmFjdCdzIFdhc20gYnl0ZWNvZGUuCgojIEFyZ3VtZW50cwoKKiBgbmV3X3dhc21faGFzaGAgLSBIYXNoIGlkZW50aWZpZXIgZm9yIHRoZSBieXRlY29kZSB0aGF0IHNob3VsZCBiZQpoZW5jZWZvcnRoIHVzZWQgYnkgdGhpcyBjb250cmFjdC4gVGhlIGJ5dGVjb2RlIG11c3QgYWxyZWFkeSBiZQppbnN0YWxsZWQgYW5kIHByZXNlbnQgb24tY2hhaW4uCgojIFBhbmljcwoKKiBJZiB0aGUgV2FzbSBieXRlY29kZSBpcyBub3QgYWxyZWFkeSBpbnN0YWxsZWQgb24tY2hhaW4uAAAAAAd1cGdyYWRlAAAAAAEAAAAAAAAADW5ld193YXNtX2hhc2gAAAAAAAPuAAAAIAAAAAEAAAPpAAAAAgAAB9AAAAAFRXJyb3IAAAA=',
                'AAAAAAAAADRSZWFkIHRoZSBsYXRlc3QgbWVzc2FnZSB0byBiZSBzZW50IHRvIHRoZSBndWVzdGJvb2suAAAAC3JlYWRfbGF0ZXN0AAAAAAAAAAABAAAD6QAAB9AAAAAHTWVzc2FnZQAAAAfQAAAABUVycm9yAAAA',
                'AAAAAAAAAXFFZGl0IGEgc3BlY2lmaWVkIG1lc3NhZ2UgaW4gdGhlIGd1ZXN0Ym9vay4KCiMgQXJndW1lbnRzCgoqIGBtZXNzYWdlX2lkYCAtIFRoZSBJRCBudW1iZXIgb2YgdGhlIG1lc3NhZ2UgdG8gZWRpdC4KKiBgdGl0bGVgIC0gVGhlIHRpdGxlIG9yIHN1YmplY3Qgb2YgdGhlIGd1ZXN0Ym9vayBtZXNzYWdlLgoqIGB0ZXh0YCAtIFRoZSBib2R5IG9yIGNvbnRlbnRzIG9mIHRoZSBndWVzdGJvb2sgbWVzc2FnZS4KCiMgUGFuaWNzCgoqIElmIGJvdGggdGhlIGB0aXRsZWAgQU5EIGB0ZXh0YCBhcmd1bWVudHMgYXJlIGVtcHR5IG9yIG1pc3NpbmcuCiogSWYgdGhlcmUgaXMgbm8gYXV0aG9yaXphdGlvbiBmcm9tIHRoZSBvcmlnaW5hbCBtZXNzYWdlIGF1dGhvci4AAAAAAAAMZWRpdF9tZXNzYWdlAAAAAwAAAAAAAAAKbWVzc2FnZV9pZAAAAAAABAAAAAAAAAAFdGl0bGUAAAAAAAAQAAAAAAAAAAR0ZXh0AAAAEAAAAAEAAAPpAAAAAgAAB9AAAAAFRXJyb3IAAAA=',
                'AAAAAAAAALZSZWFkIGEgc3BlY2lmaWVkIG1lc3NhZ2UgZnJvbSB0aGUgZ3Vlc3Rib29rLgoKIyBBcmd1bWVudHMKCiogYG1lc3NhZ2VfaWRgIC0gVGhlIElEIG51bWJlciBvZiB0aGUgbWVzc2FnZSB0byByZXRyaWV2ZS4KCiMgUGFuaWNzCgoqIElmIHRoZSBtZXNzYWdlIElEIGlzIG5vdCBhc3NvY2lhdGVkIHdpdGggYSBtZXNzYWdlLgAAAAAADHJlYWRfbWVzc2FnZQAAAAEAAAAAAAAACm1lc3NhZ2VfaWQAAAAAAAQAAAABAAAD6QAAB9AAAAAHTWVzc2FnZQAAAAfQAAAABUVycm9yAAAA',
                'AAAAAAAAAZFJbml0aWFsaXplcyB0aGUgZ3Vlc3Rib29rIHdpdGggYSB3YXJtIHdlbGNvbWUgbWVzc2FnZSBmb3IgcHJvc3BlY3RpdmUKc2lnbmVycyB0byByZWFkLgoKIyBBcmd1bWVudHMKCiogYGFkbWluYCAtIFRoZSBhZGRyZXNzIHdoaWNoIHdpbGwgYmUgdGhlIG93bmVyIGFuZCBhZG1pbmlzdHJhdG9yIG9mIHRoZQpndWVzdGJvb2suCiogYHRpdGxlYCAtIFRoZSB0aXRsZSBvciBzdWJqZWN0IG9mIHRoZSB3ZWxjb21lIG1lc3NhZ2UuCiogYHRleHRgIC0gVGhlIGJvZHkgb3IgY29udGVudHMgb2YgdGhlIHdlbGNvbWUgbWVzc2FnZS4KCiMgUGFuaWNzCgoqIElmIHRoZSBgdGl0bGVgIGFyZ3VtZW50IGlzIGVtcHR5IG9yIG1pc3NpbmcuCiogSWYgdGhlIGB0ZXh0YCBhcmd1bWVudCBpcyBlbXB0eSBvciBtaXNzaW5nLgAAAAAAAA1fX2NvbnN0cnVjdG9yAAAAAAAAAwAAAAAAAAAFYWRtaW4AAAAAAAATAAAAAAAAAAV0aXRsZQAAAAAAABAAAAAAAAAABHRleHQAAAAQAAAAAQAAA+kAAAACAAAH0AAAAAVFcnJvcgAAAA==',
                'AAAAAAAAATRXcml0ZSBhIG1lc3NhZ2UgdG8gdGhlIGd1ZXN0Ym9vay4KCiMgQXJndW1lbnRzCgoqIGBhdXRob3JgIC0gVGhlIHNlbmRlciBvZiB0aGUgbWVzc2FnZS4KKiBgdGl0bGVgIC0gVGhlIHRpdGxlIG9yIHN1YmplY3Qgb2YgdGhlIGd1ZXN0Ym9vayBtZXNzYWdlLgoqIGB0ZXh0YCAtIFRoZSBib2R5IG9yIGNvbnRlbnRzIG9mIHRoZSBndWVzdGJvb2sgbWVzc2FnZS4KCiMgUGFuaWNzCgoqIElmIHRoZSBgdGl0bGVgIGFyZ3VtZW50IGlzIGVtcHR5IG9yIG1pc3NpbmcuCiogSWYgdGhlIGB0ZXh0YCBhcmd1bWVudCBpcyBlbXB0eSBvciBtaXNzaW5nLgAAAA13cml0ZV9tZXNzYWdlAAAAAAAAAwAAAAAAAAAGYXV0aG9yAAAAAAATAAAAAAAAAAV0aXRsZQAAAAAAABAAAAAAAAAABHRleHQAAAAQAAAAAQAAA+kAAAAEAAAH0AAAAAVFcnJvcgAAAA==',
                'AAAAAAAAAIVDbGFpbSBhbnkgZG9uYXRpb25zIHRoYXQgaGF2ZSBiZWVuIG1hZGUgdG8gdGhlIGd1ZXN0Ym9vayBjb250cmFjdC4KCiMgUGFuaWNzCgoqIElmIHRoZSBjb250cmFjdCBpcyBub3QgaG9sZGluZyBhbnkgZG9uYXRpb25zIGJhbGFuY2UuAAAAAAAAD2NsYWltX2RvbmF0aW9ucwAAAAABAAAAAAAAAAV0b2tlbgAAAAAAABMAAAABAAAD6QAAAAsAAAfQAAAABUVycm9yAAAA',
                'AAAABAAAAAAAAAAAAAAABUVycm9yAAAAAAAABAAAAC5UaGUgcHJvdmlkZWQgbWVzc2FnZSBpcyBtYWxmb3JtZWQgaW4gc29tZSB3YXkuAAAAAAAOSW52YWxpZE1lc3NhZ2UAAAAAAAEAAAAlVGhlIG1lc3NhZ2UgcmVxdWVzdGVkIGRvZXMgbm90IGV4aXN0LgAAAAAAAA1Ob1N1Y2hNZXNzYWdlAAAAAAAAAgAAACxBZGRyZXNzIGlzIG5vdCBhbGxvd2VkIHRvIGVkaXQgdGhpcyBtZXNzYWdlLgAAABJVbmF1dGhvcml6ZWRUb0VkaXQAAAAAAAMAAAAjQ29udHJhY3QgaGFzIG5vIGRvbmF0aW9ucyB0byBjbGFpbS4AAAAAC05vRG9uYXRpb25zAAAAAAQ=',
                'AAAAAQAAAAAAAAAAAAAAB01lc3NhZ2UAAAAABAAAAAAAAAAGYXV0aG9yAAAAAAATAAAAAAAAAAZsZWRnZXIAAAAAAAQAAAAAAAAABHRleHQAAAAQAAAAAAAAAAV0aXRsZQAAAAAAABA=',
            ]),
            options,
        );
    }

    static deploy<T = Client>(
        args: { admin: string | Address; title: string; text: string },
        options: MethodOptions &
            Omit<ContractClientOptions, 'contractId'> & { salt?: Uint8Array; address?: string } & (
                | { wasmHash: Uint8Array | string; format?: 'hex' | 'base64'; externalRef?: never }
                | { externalRef: ExternalExecutableRef; wasmHash?: never; format?: never }
            ),
    ): Promise<AssembledTransaction<T>> {
        return ContractClient.deploy(args, options);
    }
    public readonly fromJson = {
        upgrade: this.txFromJson<Result<null, Error>>,
        read_latest: this.txFromJson<Result<Message, Error>>,
        edit_message: this.txFromJson<Result<null, Error>>,
        read_message: this.txFromJson<Result<Message, Error>>,
        write_message: this.txFromJson<Result<number, Error>>,
        claim_donations: this.txFromJson<Result<bigint, Error>>,
    };

    /** @deprecated Use fromJson instead. */
    public readonly fromJSON = this.fromJson;
}
