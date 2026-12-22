// SPDX-License-Identifier: GPL-3.0-only
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {
    IPaymaster,
    ExecutionResult,
    PAYMASTER_VALIDATION_SUCCESS_MAGIC
} from "@matterlabs/zksync-contracts/contracts/l2-contracts/interfaces/IPaymaster.sol";
import {IPaymasterFlow} from "@matterlabs/zksync-contracts/contracts/l2-contracts/interfaces/IPaymasterFlow.sol";
import {Transaction} from "@matterlabs/zksync-contracts/contracts/l2-contracts/L2ContractHelper.sol";

interface IRegistryView {
    function userIdOf(address account) external view returns (bytes32);
    function isActive(bytes32 id) external view returns (bool);
}

/// @title TournamentPaymaster
/// @notice Sponsors gas so players and directors never hold ETH.
/// @dev An unrestricted paymaster is a faucet, so this one limits what it pays for, for
///      whom, and how much:
///      - only the (target, selector) pairs the owner opens, each for one audience;
///      - only plain accounts, or account code the owner approves, because an account with
///        its own code can declare an allowed call and then execute anything at all;
///      - a daily spending cap, which bounds what any abuse can cost. It does not stop an
///        abuser from using up a day's budget, so keep newcomers limited and deactivate
///        players who misbehave.
///      Everything here runs inside bootloader validation, where reverting is the only way
///      to decline: the transaction is then dropped and the paymaster pays nothing.
contract TournamentPaymaster is IPaymaster, Ownable2Step {
    // Hardcoded rather than imported from Constants.sol, which pulls in system contracts
    // that do not compile under vanilla solc. The value is fixed by the protocol: see
    // BOOTLOADER_FORMAL_ADDRESS in the zksync-contracts package.
    address payable constant BOOTLOADER_FORMAL_ADDRESS = payable(address(0x8001));

    /// @notice Who a call is sponsored for. Operators qualify for every open call.
    enum Audience {
        Closed,
        Newcomer, // anyone, up to a daily number: claiming a username
        Player, // an active player in the registry
        Operator // directors and staff
    }

    IRegistryView public immutable registry;

    /// @notice target => selector => audience.
    mapping(address => mapping(bytes4 => Audience)) public audienceOf;
    /// @notice Trusted senders, such as directors: exempt from cooldown and audience.
    mapping(address => bool) public operator;
    /// @notice Last sponsored time per sender and call, for the cooldown.
    mapping(address => mapping(bytes4 => uint64)) public lastSponsoredAt;
    /// @notice Account code that may be sponsored, by code hash. Approve only code that
    ///         executes exactly the call it declares.
    mapping(bytes32 => bool) public approvedAccountCode;

    /// @notice Minimum seconds between two sponsored uses of one call by a non-operator.
    uint64 public cooldown;
    /// @notice Refuse to sponsor a transaction asking for more gas than this.
    uint256 public maxSponsoredGas;
    bool public paused;

    /// @notice Most this contract spends on gas in one day (UTC), in wei.
    uint128 public dailyBudget;
    /// @notice Today's spending stops when the balance would fall below this.
    /// @dev Signed: top-ups and withdrawals move it with the balance, which keeps what is
    ///      left of the day's budget unchanged, even when that takes it below zero.
    int256 public spendFloor;
    /// @notice The day spendFloor belongs to, as _today() counts them; 0 means none yet.
    uint256 public budgetDay;

    /// @notice Newcomer calls sponsored per day.
    uint32 public newcomerDailyLimit;
    uint32 private _newcomers;
    uint64 private _newcomerDay;

    event CallAllowed(address indexed target, bytes4 indexed selector, Audience audience);
    event OperatorSet(address indexed account, bool isOperator);
    event AccountCodeSet(bytes32 indexed codeHash, bool approved);
    event CooldownSet(uint64 cooldown);
    event MaxSponsoredGasSet(uint256 maxGas);
    event DailyBudgetSet(uint128 budget);
    event NewcomerDailyLimitSet(uint32 limit);
    event PausedSet(bool paused);
    event Funded(address indexed from, uint256 amount);
    event Withdrawn(address indexed to, uint256 amount);
    event Sponsored(address indexed sender, address indexed target, bytes4 indexed selector, uint256 cost);

    error OnlyBootloader();
    error PaymasterPaused();
    error UnsupportedFlow();
    error CallNotAllowed();
    error AccountNotSupported();
    error OperatorOnly();
    error PlayerOnly();
    error NewcomerLimitReached();
    error GasLimitTooHigh();
    error CooldownActive();
    error ShortPaymasterInput();
    error InsufficientBalance();
    error BudgetExhausted();
    error FeeTransferFailed();
    error WithdrawFailed();

    modifier onlyBootloader() {
        if (msg.sender != BOOTLOADER_FORMAL_ADDRESS) revert OnlyBootloader();
        _;
    }

    constructor(
        address initialOwner,
        IRegistryView registry_,
        uint64 cooldown_,
        uint256 maxSponsoredGas_,
        uint128 dailyBudget_,
        uint32 newcomerDailyLimit_
    ) Ownable(initialOwner) {
        registry = registry_;
        cooldown = cooldown_;
        maxSponsoredGas = maxSponsoredGas_;
        dailyBudget = dailyBudget_;
        newcomerDailyLimit = newcomerDailyLimit_;
    }

    // ------------------------------------------------------------- validation

    function validateAndPayForPaymasterTransaction(
        bytes32, /*_txHash*/
        bytes32, /*_suggestedSignedHash*/
        Transaction calldata _transaction
    ) external payable onlyBootloader returns (bytes4 magic, bytes memory context) {
        magic = PAYMASTER_VALIDATION_SUCCESS_MAGIC;

        if (_transaction.paymasterInput.length < 4) revert ShortPaymasterInput();
        if (bytes4(_transaction.paymasterInput[0:4]) != IPaymasterFlow.general.selector) {
            revert UnsupportedFlow();
        }

        address target = address(uint160(_transaction.to));
        address sender = address(uint160(_transaction.from));

        // An empty or malformed calldata has no selector to check, so refuse it outright.
        if (_transaction.data.length < 4) revert CallNotAllowed();
        bytes4 selector = bytes4(_transaction.data[0:4]);

        bytes4 reason = refusalFor(sender, target, selector);
        if (reason != bytes4(0)) {
            assembly {
                mstore(0, reason)
                revert(0, 4)
            }
        }
        if (_transaction.gasLimit > maxSponsoredGas) revert GasLimitTooHigh();

        if (!operator[sender]) {
            lastSponsoredAt[sender][selector] = uint64(block.timestamp);
            if (audienceOf[target][selector] == Audience.Newcomer) _countNewcomer();
        }

        uint256 requiredETH = _transaction.gasLimit * _transaction.maxFeePerGas;
        uint256 balance = address(this).balance;
        if (balance < requiredETH) revert InsufficientBalance();

        // Measuring against the balance counts what was really spent: unused gas is
        // refunded here before the next transaction is validated.
        if (budgetDay != _today()) {
            budgetDay = _today();
            spendFloor = int256(balance) - int256(uint256(dailyBudget));
        }
        if (int256(balance - requiredETH) < spendFloor) revert BudgetExhausted();

        (bool ok,) = BOOTLOADER_FORMAL_ADDRESS.call{value: requiredETH}("");
        if (!ok) revert FeeTransferFailed();

        emit Sponsored(sender, target, selector, requiredETH);
        context = "";
    }

    /// @notice Why a call would not be sponsored right now: the selector of the error that
    ///         validation would raise, or zero. Gas limit and fee are not considered.
    /// @dev Lets a client find out beforehand, since a declined transaction is just dropped.
    function refusalFor(address sender, address target, bytes4 selector) public view returns (bytes4) {
        if (paused) return PaymasterPaused.selector;
        Audience audience = audienceOf[target][selector];
        if (audience == Audience.Closed) return CallNotAllowed.selector;

        if (!operator[sender]) {
            if (sender.code.length != 0 && !approvedAccountCode[sender.codehash]) {
                return AccountNotSupported.selector;
            }
            if (audience == Audience.Operator) return OperatorOnly.selector;
            if (audience == Audience.Player) {
                bytes32 id = registry.userIdOf(sender);
                if (id == bytes32(0) || !registry.isActive(id)) return PlayerOnly.selector;
            }
            uint64 last = lastSponsoredAt[sender][selector];
            if (last != 0 && block.timestamp < uint256(last) + cooldown) return CooldownActive.selector;
            if (audience == Audience.Newcomer) {
                uint32 used = _newcomerDay == _today() ? _newcomers : 0;
                if (used >= newcomerDailyLimit) return NewcomerLimitReached.selector;
            }
        }
        if (budgetDay == _today() && int256(address(this).balance) <= spendFloor) {
            return BudgetExhausted.selector;
        }
        return bytes4(0);
    }

    function _countNewcomer() private {
        uint64 today = uint64(_today());
        if (_newcomerDay != today) {
            _newcomerDay = today;
            _newcomers = 0;
        }
        ++_newcomers;
    }

    /// @dev The UTC day, counted from 1 so that a stored 0 never passes for a day.
    function _today() private view returns (uint256) {
        return block.timestamp / 1 days + 1;
    }

    function postTransaction(
        bytes calldata, /*_context*/
        Transaction calldata, /*_transaction*/
        bytes32, /*_txHash*/
        bytes32, /*_suggestedSignedHash*/
        ExecutionResult, /*_txResult*/
        uint256 /*_maxRefundedGas*/
    ) external payable onlyBootloader {
        // Unused: refunds return to this contract automatically.
    }

    // ---------------------------------------------------------------- config

    /// @notice Open one (target, selector) pair to an audience, or close it.
    /// @dev Deliberately per-selector rather than per-contract. Sponsoring a whole contract
    ///      would also sponsor its owner-only functions, which the owner can afford to pay.
    function setAllowed(address target, bytes4 selector, Audience audience) external onlyOwner {
        audienceOf[target][selector] = audience;
        emit CallAllowed(target, selector, audience);
    }

    function setAllowedBatch(address target, bytes4[] calldata selectors, Audience audience) external onlyOwner {
        for (uint256 i; i < selectors.length; ++i) {
            audienceOf[target][selectors[i]] = audience;
            emit CallAllowed(target, selectors[i], audience);
        }
    }

    function setOperator(address account, bool isOperator) external onlyOwner {
        operator[account] = isOperator;
        emit OperatorSet(account, isOperator);
    }

    function setApprovedAccountCode(bytes32 codeHash, bool approved) external onlyOwner {
        approvedAccountCode[codeHash] = approved;
        emit AccountCodeSet(codeHash, approved);
    }

    function setCooldown(uint64 cooldown_) external onlyOwner {
        cooldown = cooldown_;
        emit CooldownSet(cooldown_);
    }

    function setMaxSponsoredGas(uint256 maxGas) external onlyOwner {
        maxSponsoredGas = maxGas;
        emit MaxSponsoredGasSet(maxGas);
    }

    /// @notice Change the daily cap. Today's spending starts again from zero.
    function setDailyBudget(uint128 budget) external onlyOwner {
        dailyBudget = budget;
        budgetDay = 0;
        emit DailyBudgetSet(budget);
    }

    function setNewcomerDailyLimit(uint32 limit) external onlyOwner {
        newcomerDailyLimit = limit;
        emit NewcomerDailyLimitSet(limit);
    }

    function setPaused(bool paused_) external onlyOwner {
        paused = paused_;
        emit PausedSet(paused_);
    }

    // --------------------------------------------------------------- funding

    /// @dev A top-up does not raise today's budget: see spendFloor.
    receive() external payable {
        if (budgetDay == _today()) spendFloor += int256(msg.value);
        emit Funded(msg.sender, msg.value);
    }

    function withdraw(address payable to, uint256 amount) external onlyOwner {
        uint256 value = amount == 0 ? address(this).balance : amount;
        (bool ok,) = to.call{value: value}("");
        if (!ok) revert WithdrawFailed();
        if (budgetDay == _today()) spendFloor -= int256(value);
        emit Withdrawn(to, value);
    }
}
