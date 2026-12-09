/**
 * Error Enum: Error
 */
export const Error = {
    /**
     * The provided message is malformed in some way.
     */
    1: { message: 'InvalidMessage' },
    /**
     * The message requested does not exist.
     */
    2: { message: 'NoSuchMessage' },
    /**
     * Address is not allowed to edit this message.
     */
    3: { message: 'UnauthorizedToEdit' },
    /**
     * Contract has no donations to claim.
     */
    4: { message: 'NoDonations' },
};

/**
 * Struct: Message
 */
export interface Message {
    author: string;
    ledger: number;
    text: string;
    title: string;
}
