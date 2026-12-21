// SPDX-License-Identifier: MIT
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

/// @title TournamentPaymaster
/// @notice Sponsors gas so players and directors never hold ETH.
/// @dev An unrestricted paymaster is a faucet, so this one is closed by default and opened
///      one (target, selector) pair at a time. Everything here runs inside bootloader
///      validation, where reverting is the only way to decline: the transaction is then
///      dropped and the paymaster pays nothing.
contract TournamentPaymaster is IPaymaster, Ownable2Step {
    // Hardcoded rather than imported from Constants.sol, which pulls in system contracts
    // that do not compile under vanilla solc. The value is fixed by the protocol: see
    // BOOTLOADER_FORMAL_ADDRESS in the zksync-contracts package.
    address payable constant BOOTLOADER_FORMAL_ADDRESS = payable(address(0x8001));

    /// @notice target => selector => sponsored.
    mapping(address => mapping(bytes4 => bool)) public allowed;
    /// @notice Addresses exempt from the cooldown: directors, who send bursts during play.
    mapping(address => bool) public operator;
    /// @notice Last sponsored timestamp per sender, for the cooldown.
    mapping(address => uint64) public lastSponsoredAt;

    /// @notice Minimum seconds between sponsored transactions from one non-operator sender.
    uint64 public cooldown;
    /// @notice Refuse to sponsor a transaction asking for more gas than this.
    uint256 public maxSponsoredGas;
    bool public paused;

    event CallAllowed(address indexed target, bytes4 indexed selector, bool allowed);
    event OperatorSet(address indexed account, bool isOperator);
    event CooldownSet(uint64 cooldown);
    event MaxSponsoredGasSet(uint256 maxGas);
    event PausedSet(bool paused);
    event Funded(address indexed from, uint256 amount);
    event Withdrawn(address indexed to, uint256 amount);
    event Sponsored(address indexed sender, address indexed target, bytes4 indexed selector, uint256 cost);

    error OnlyBootloader();
    error PaymasterPaused();
    error UnsupportedFlow();
    error CallNotAllowed();
    error GasLimitTooHigh();
    error CooldownActive();
    error ShortPaymasterInput();
    error InsufficientBalance();
    error FeeTransferFailed();
    error WithdrawFailed();

    modifier onlyBootloader() {
        if (msg.sender != BOOTLOADER_FORMAL_ADDRESS) revert OnlyBootloader();
        _;
    }

    constructor(address initialOwner, uint64 cooldown_, uint256 maxSponsoredGas_) Ownable(initialOwner) {
        cooldown = cooldown_;
        maxSponsoredGas = maxSponsoredGas_;
    }

    // ------------------------------------------------------------- validation

    function validateAndPayForPaymasterTransaction(
        bytes32, /*_txHash*/
        bytes32, /*_suggestedSignedHash*/
        Transaction calldata _transaction
    ) external payable onlyBootloader returns (bytes4 magic, bytes memory context) {
        magic = PAYMASTER_VALIDATION_SUCCESS_MAGIC;

        if (paused) revert PaymasterPaused();
        if (_transaction.paymasterInput.length < 4) revert ShortPaymasterInput();
        if (bytes4(_transaction.paymasterInput[0:4]) != IPaymasterFlow.general.selector) {
            revert UnsupportedFlow();
        }

        address target = address(uint160(_transaction.to));
        address sender = address(uint160(_transaction.from));

        // An empty or malformed calldata has no selector to check, so refuse it outright.
        if (_transaction.data.length < 4) revert CallNotAllowed();
        bytes4 selector = bytes4(_transaction.data[0:4]);
        if (!allowed[target][selector]) revert CallNotAllowed();

        if (_transaction.gasLimit > maxSponsoredGas) revert GasLimitTooHigh();

        if (!operator[sender]) {
            uint64 last = lastSponsoredAt[sender];
            if (last != 0 && block.timestamp < uint256(last) + cooldown) revert CooldownActive();
            lastSponsoredAt[sender] = uint64(block.timestamp);
        }

        uint256 requiredETH = _transaction.gasLimit * _transaction.maxFeePerGas;
        if (address(this).balance < requiredETH) revert InsufficientBalance();

        (bool ok,) = BOOTLOADER_FORMAL_ADDRESS.call{value: requiredETH}("");
        if (!ok) revert FeeTransferFailed();

        emit Sponsored(sender, target, selector, requiredETH);
        context = "";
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

    /// @notice Open or close one (target, selector) pair.
    /// @dev Deliberately per-selector rather than per-contract. Sponsoring a whole contract
    ///      would also sponsor its owner-only functions, which the owner can afford to pay.
    function setAllowed(address target, bytes4 selector, bool isAllowed) external onlyOwner {
        allowed[target][selector] = isAllowed;
        emit CallAllowed(target, selector, isAllowed);
    }

    function setAllowedBatch(address target, bytes4[] calldata selectors, bool isAllowed) external onlyOwner {
        for (uint256 i; i < selectors.length; ++i) {
            allowed[target][selectors[i]] = isAllowed;
            emit CallAllowed(target, selectors[i], isAllowed);
        }
    }

    function setOperator(address account, bool isOperator) external onlyOwner {
        operator[account] = isOperator;
        emit OperatorSet(account, isOperator);
    }

    function setCooldown(uint64 cooldown_) external onlyOwner {
        cooldown = cooldown_;
        emit CooldownSet(cooldown_);
    }

    function setMaxSponsoredGas(uint256 maxGas) external onlyOwner {
        maxSponsoredGas = maxGas;
        emit MaxSponsoredGasSet(maxGas);
    }

    function setPaused(bool paused_) external onlyOwner {
        paused = paused_;
        emit PausedSet(paused_);
    }

    // --------------------------------------------------------------- funding

    receive() external payable {
        emit Funded(msg.sender, msg.value);
    }

    function withdraw(address payable to, uint256 amount) external onlyOwner {
        uint256 value = amount == 0 ? address(this).balance : amount;
        (bool ok,) = to.call{value: value}("");
        if (!ok) revert WithdrawFailed();
        emit Withdrawn(to, value);
    }
}
