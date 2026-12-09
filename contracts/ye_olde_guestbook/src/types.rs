use soroban_sdk::{contracterror, contracttype, Address, String};

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Admin,        // : address
    MessageCount, // : u32
    Message(u32), // : Message
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Message {
    pub author: Address,
    pub ledger: u32,
    pub title: String,
    pub text: String,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// The provided message is malformed in some way.
    InvalidMessage = 1,
    /// The message requested does not exist.
    NoSuchMessage = 2,
    /// Address is not allowed to edit this message.
    UnauthorizedToEdit = 3,
    /// Contract has no donations to claim.
    NoDonations = 4,
}
