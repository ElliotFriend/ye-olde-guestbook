import { rpc } from '#lib/stellar/rpc.js';
import type { Message } from 'ye-olde-guestbook';
import { GUESTBOOK_CONTRACT_ID } from '#lib/contracts/ye-olde-guestbook.js';
import { Address, Contract, xdr, scValToNative } from '@stellar/stellar-sdk';

interface MessageWithIndex extends Message {
    id: number;
}

export async function getMessageCount() {
    const result = await rpc.getLedgerEntries(new Contract(GUESTBOOK_CONTRACT_ID).getFootprint());

    const instance = contractData(result.entries[0].val).val;
    if (instance.type !== 'scvContractInstance') {
        throw new Error(`Expected a contract instance, got ${instance.type}`);
    }

    const messageCount = instance.instance.storage?.find((item) => item.val.type === 'scvU32');
    if (messageCount?.val.type !== 'scvU32') {
        throw new Error('Message count not found in contract instance storage');
    }

    return messageCount.val.u32;
}

export async function getWelcomeMessage(): Promise<Message> {
    const result = await rpc.getLedgerEntries(buildMessageLedgerKey(1));
    return scValToNative(contractData(result.entries[0].val).val);
}

export async function getAllMessages(): Promise<MessageWithIndex[]> {
    const totalCount = await getMessageCount();
    const ledgerKeysArray = [];

    // if the total count is only 1, then we have just the welcome message
    if (totalCount < 2) {
        return [];
    }

    for (let messageId = 2; messageId <= totalCount; messageId++) {
        ledgerKeysArray.push(buildMessageLedgerKey(messageId));
    }

    // Stellar RPC accepts at most 200 ledger keys per `getLedgerEntries`
    // request, so we ask for them in batches.
    const MAX_LEDGER_KEYS = 200;
    const messages: MessageWithIndex[] = [];
    for (let offset = 0; offset < ledgerKeysArray.length; offset += MAX_LEDGER_KEYS) {
        const chunk = ledgerKeysArray.slice(offset, offset + MAX_LEDGER_KEYS);
        const result = await rpc.getLedgerEntries(...chunk);
        for (const message of result.entries) {
            const entry = contractData(message.val);
            const key = scValToNative(entry.key)[1]; // scVal of the key is ['Message', 2]
            const val = scValToNative(entry.val) as MessageWithIndex;
            val.id = key;
            messages.push(val);
        }
    }

    return messages;
}

function contractData(data: xdr.LedgerEntryData): xdr.ContractDataEntry {
    if (data.type !== 'contractData') {
        throw new Error(`Expected a contract data entry, got ${data.type}`);
    }
    return data.contractData;
}

function buildMessageLedgerKey(messageId: number) {
    const ledgerKey = xdr.LedgerKey.contractData(
        new xdr.LedgerKeyContractData({
            contract: new Address(GUESTBOOK_CONTRACT_ID).toScAddress(),
            key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Message'), xdr.ScVal.scvU32(messageId)]),
            durability: xdr.ContractDataDurability.persistent,
        }),
    );

    return ledgerKey;
}
