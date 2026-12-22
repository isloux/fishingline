// SPDX-License-Identifier: GPL-3.0-only
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";

/// @title PlayerRegistry
/// @notice Maps pseudonymous player identities to the smart accounts that control them.
/// @dev Identity is deliberately separate from tournament logic. A player keeps their
///      userId, display name and history even if TournamentManager is redeployed between
///      seasons, because the userId is derived from the username and never from an address.
contract PlayerRegistry is Ownable2Step {
    /// @dev Namespaces userIds so they cannot collide with ids from another deployment.
    bytes32 public constant NAMESPACE = keccak256("poker.player.v1");

    /// @dev Field order is load-bearing: account (20) + registeredAt (8) + active (1) is
    ///      29 bytes, so they share one slot and displayName takes the next. Putting
    ///      displayName between them costs a third slot for no benefit.
    struct Player {
        address account; // current controlling smart account
        uint64 registeredAt;
        bool active;
        bytes32 displayName; // username as typed, at most 31 bytes
    }

    mapping(bytes32 userId => Player) private _players;
    mapping(address account => bytes32 userId) public userIdOf;

    event PlayerRegistered(bytes32 indexed userId, address indexed account, bytes32 displayName);
    event PlayerRecovered(
        bytes32 indexed userId, address indexed previousAccount, address indexed newAccount, string reason
    );
    event PlayerDeactivated(bytes32 indexed userId);
    event PlayerReactivated(bytes32 indexed userId);

    error EmptyUsername();
    error InvalidUsername();
    error UsernameTaken();
    error AccountAlreadyLinked();
    error UnknownPlayer();
    error ZeroAccount();

    constructor(address initialOwner) Ownable(initialOwner) {}

    // ---------------------------------------------------------------- players

    /// @notice Claim a username and link it to the calling account.
    /// @dev Called by the player's own smart account, so msg.sender is the authorization.
    ///      Uniqueness is case-insensitive: "Zoe" and "zoe" resolve to the same userId.
    function claimUsername(bytes32 username) external returns (bytes32 id) {
        if (username == bytes32(0)) revert EmptyUsername();
        _checkUsername(username);
        if (userIdOf[msg.sender] != bytes32(0)) revert AccountAlreadyLinked();

        id = userIdFor(username);
        if (_players[id].account != address(0)) revert UsernameTaken();

        _players[id] =
            Player({account: msg.sender, displayName: username, registeredAt: uint64(block.timestamp), active: true});
        userIdOf[msg.sender] = id;

        emit PlayerRegistered(id, msg.sender, username);
    }

    /// @notice Reassign a player identity to a new account after off-chain verification.
    /// @dev The escape hatch for a lost passkey. Deliberately public rather than silent:
    ///      the event makes every reassignment auditable.
    function recoverAccount(bytes32 id, address newAccount, string calldata reason) external onlyOwner {
        Player storage p = _players[id];
        if (p.account == address(0)) revert UnknownPlayer();
        if (newAccount == address(0)) revert ZeroAccount();
        if (userIdOf[newAccount] != bytes32(0)) revert AccountAlreadyLinked();

        address previous = p.account;
        delete userIdOf[previous];
        p.account = newAccount;
        userIdOf[newAccount] = id;

        emit PlayerRecovered(id, previous, newAccount, reason);
    }

    function setActive(bytes32 id, bool active) external onlyOwner {
        Player storage p = _players[id];
        if (p.account == address(0)) revert UnknownPlayer();
        p.active = active;
        if (active) emit PlayerReactivated(id);
        else emit PlayerDeactivated(id);
    }

    // ----------------------------------------------------------------- views

    /// @notice Derive the canonical userId for a username, normalizing case.
    function userIdFor(bytes32 username) public pure returns (bytes32) {
        return keccak256(abi.encode(NAMESPACE, _normalize(username)));
    }

    function playerOf(bytes32 id) external view returns (Player memory) {
        return _players[id];
    }

    function accountOf(bytes32 id) external view returns (address) {
        return _players[id].account;
    }

    function isActive(bytes32 id) external view returns (bool) {
        return _players[id].active;
    }

    function isRegistered(bytes32 id) external view returns (bool) {
        return _players[id].account != address(0);
    }

    // -------------------------------------------------------------- internal

    /// @dev 3 to 31 of A-Z a-z 0-9 _ . - followed only by zeros, so that no name can pass
    ///      for another through hidden or lookalike characters. Same rule as ledger/username.ts.
    function _checkUsername(bytes32 name) internal pure {
        uint256 length;
        while (length < 32 && name[length] != 0) {
            bytes1 c = name[length];
            bool ok = (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || (c >= "0" && c <= "9") || c == "_"
                || c == "." || c == "-";
            if (!ok) revert InvalidUsername();
            ++length;
        }
        if (length < 3 || length > 31) revert InvalidUsername();
        for (uint256 i = length + 1; i < 32; ++i) {
            if (name[i] != 0) revert InvalidUsername();
        }
    }

    /// @dev Lowercases ASCII A-Z so username claims are case-insensitive. Normalizing
    ///      on-chain rather than trusting a client-supplied normalized form removes the
    ///      possibility of a caller claiming "Zoe" while keying the slot as something else.
    function _normalize(bytes32 name) internal pure returns (bytes32) {
        bytes memory b = abi.encodePacked(name);
        for (uint256 i; i < 32; ++i) {
            uint8 c = uint8(b[i]);
            if (c >= 0x41 && c <= 0x5A) {
                b[i] = bytes1(c + 32);
            }
        }
        return bytes32(b);
    }
}
