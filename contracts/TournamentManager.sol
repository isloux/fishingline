// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";

interface IPlayerRegistry {
    function userIdOf(address account) external view returns (bytes32);
    function isActive(bytes32 id) external view returns (bool);
}

/// @title TournamentManager
/// @notice Public notary for live Texas Hold'em freezeout tournaments: records who entered
///         and the order in which they were eliminated, then locks the result permanently.
/// @dev Finishing places are derived, never stored. The contract keeps only the elimination
///      order and the field size; place_k = confirmedCount - k. There is therefore no way
///      for a stored place to disagree with the elimination order.
contract TournamentManager is Ownable2Step {
    enum TournamentStatus {
        Registering,
        Running,
        Finished,
        Locked,
        Cancelled
    }

    enum EntryStatus {
        None,
        Registered,
        Withdrawn,
        NoShow,
        Eliminated
    }

    /// @dev One slot. Seasons are identified by number, not name.
    struct Season {
        uint64 startsAt;
        uint64 endsAt;
        uint32 tournamentCount;
        bool open;
    }

    /// @dev Field order is load-bearing: 4+4+2+1+1 = 12 bytes, then a 20-byte address
    ///      fills slot 0 exactly. Every field the hot path reads or writes lives there,
    ///      so register() and the onlyDirector check touch one storage slot between them.
    ///
    ///      No schedule is held here. Start times, level structure and when late
    ///      registration should close vary by tournament and are the frontend's business;
    ///      the chain records only that the director closed it.
    struct Tournament {
        uint32 seasonId;
        uint32 confirmedCount; // the field size
        uint16 eliminatedCount;
        TournamentStatus status;
        bool lateRegOpen;
        address director;
        bytes32 logRoot; // hash chain head from the director's device
        bytes32 orderHash; // running hash of the elimination order
        bytes32 resultsHash; // commits to the full standing at lock
    }

    /// @dev Two slots. registeredAt, status and elimPosPlus1 all share slot 1, which has
    ///      23 spare bytes after registeredAt. Holding the elimination position here rather
    ///      than in its own mapping removes a cold SSTORE from every elimination.
    struct Entry {
        bytes32 player;
        uint64 registeredAt;
        EntryStatus status;
        uint16 elimPosPlus1; // position in the elimination order, + 1; 0 means not eliminated
        uint16 eliminatedBy; // entry index of the knockout player, or NO_ELIMINATOR
        uint16 knockouts; // busts credited to this entry, which proves it played
    }

    /// @notice One recorded bust: who went out, and who put them out.
    struct Knockout {
        uint16 entryIdx;
        uint16 by; // NO_ELIMINATOR when nobody is credited
    }

    /// @dev Sentinel for a bust with no knockout credited: a player blinded off while
    ///      absent, a split pot with no single winner, or a removal for a rule breach.
    ///      Reachable only as a sentinel, since register() caps indexes below this value.
    uint16 public constant NO_ELIMINATOR = type(uint16).max;

    IPlayerRegistry public immutable registry;

    uint32 public seasonCount;
    uint32 public tournamentCount;

    mapping(uint32 seasonId => Season) public seasons;
    mapping(uint32 tournamentId => Tournament) public tournaments;

    mapping(uint32 tournamentId => Entry[]) private _entries;
    /// @dev tournamentId => player => entryIdx + 1 of the player's one entry; 0 means they
    ///      never entered. A player who withdrew or was a no-show gets the same entry back,
    ///      so repeating register() and withdraw() cannot grow the list.
    mapping(uint32 => mapping(bytes32 => uint32)) private _activeEntryPlus1;

    event SeasonCreated(uint32 indexed seasonId, uint64 startsAt, uint64 endsAt);
    event SeasonClosed(uint32 indexed seasonId);
    event TournamentCreated(uint32 indexed tournamentId, uint32 indexed seasonId, address director);
    event DirectorChanged(uint32 indexed tournamentId, address indexed director);
    event TournamentStarted(uint32 indexed tournamentId);
    event LateRegClosed(uint32 indexed tournamentId, uint32 confirmedCount);
    event TournamentCancelled(uint32 indexed tournamentId, string reason);

    // These four duplicate state that allEntries() already exposes, and are kept anyway.
    // They carry the per-action timing that no longer exists anywhere in storage, and the
    // indexed player topic turns "which tournaments am I in this season?" into one log
    // query instead of a view call per tournament. Measured cost: ~1.8% of total gas.
    event Registered(uint32 indexed tournamentId, uint16 entryIdx, bytes32 indexed player);
    event Withdrawn(uint32 indexed tournamentId, uint16 entryIdx, bytes32 indexed player);
    event NoShowRemoved(uint32 indexed tournamentId, uint16 entryIdx, bytes32 indexed player);
    /// @dev Carries elimPos (immutable once set) but no place: late registration can still
    ///      grow the field after a bust, so a place emitted here could go stale. Clients
    ///      reconstruct the full order from these events and derive places via placeOf().
    event Eliminated(
        uint32 indexed tournamentId, uint16 entryIdx, bytes32 indexed player, uint16 elimPos, uint16 eliminatedBy
    );

    /// @dev The latest bust was taken back; clients replaying the order drop it too.
    event EliminationUndone(uint32 indexed tournamentId, uint16 entryIdx, bytes32 indexed player, uint16 elimPos);

    event ResultsFinalized(uint32 indexed tournamentId, bytes32 logRoot);
    event ResultsLocked(uint32 indexed tournamentId, bytes32 resultsHash, bytes32 logRoot);
    event ResultsAmended(uint32 indexed tournamentId, bytes32 newResultsHash, string reason);

    error UnknownSeason();
    error SeasonClosedError();
    error UnknownTournament();
    error WrongStatus();
    error NotDirector();
    error NotRegisteredPlayer();
    error PlayerInactive();
    error AlreadyEntered();
    error NoActiveEntry();
    error BadEntryIndex();
    error EntryNotActive();
    error LateRegHasClosed();
    error LateRegStillOpen();
    error EmptyBatch();
    error WouldLeaveNoSurvivor();
    error NotFinished();
    error BadSchedule();
    error FieldFull();
    error SelfElimination();
    error BadEliminator();
    error SeasonEnded();
    error HasKnockouts();
    error NothingToUndo();
    error NotLatestElimination();
    error BadPreviousHash();

    constructor(address initialOwner, IPlayerRegistry registry_) Ownable(initialOwner) {
        registry = registry_;
    }

    modifier onlyDirector(uint32 t) {
        if (t >= tournamentCount) revert UnknownTournament();
        if (msg.sender != tournaments[t].director) revert NotDirector();
        _;
    }

    // --------------------------------------------------------------- seasons

    function createSeason(uint64 startsAt, uint64 endsAt)
        external
        onlyOwner
        returns (uint32 seasonId)
    {
        if (endsAt <= startsAt) revert BadSchedule();
        seasonId = seasonCount++;
        seasons[seasonId] = Season({startsAt: startsAt, endsAt: endsAt, tournamentCount: 0, open: true});
        emit SeasonCreated(seasonId, startsAt, endsAt);
    }

    function closeSeason(uint32 seasonId) external onlyOwner {
        if (seasonId >= seasonCount) revert UnknownSeason();
        seasons[seasonId].open = false;
        emit SeasonClosed(seasonId);
    }

    // ----------------------------------------------------------- tournaments

    function createTournament(uint32 seasonId, address director)
        external
        onlyOwner
        returns (uint32 t)
    {
        if (seasonId >= seasonCount) revert UnknownSeason();
        if (!seasons[seasonId].open) revert SeasonClosedError();
        if (block.timestamp > seasons[seasonId].endsAt) revert SeasonEnded();
        if (director == address(0)) revert NotDirector();

        t = tournamentCount++;
        Tournament storage tn = tournaments[t];
        tn.seasonId = seasonId;
        tn.status = TournamentStatus.Registering;
        tn.lateRegOpen = true;
        tn.director = director;

        seasons[seasonId].tournamentCount++;
        emit TournamentCreated(t, seasonId, director);
    }

    function setDirector(uint32 t, address director) external onlyOwner {
        if (director == address(0)) revert NotDirector();
        _requireStatusIn(t, TournamentStatus.Registering, TournamentStatus.Running);
        tournaments[t].director = director;
        emit DirectorChanged(t, director);
    }

    /// @notice Cards in the air. Late registration stays open until closeLateReg().
    function startTournament(uint32 t) external onlyDirector(t) {
        Tournament storage tn = tournaments[t];
        if (tn.status != TournamentStatus.Registering) revert WrongStatus();
        if (block.timestamp > seasons[tn.seasonId].endsAt) revert SeasonEnded();
        tn.status = TournamentStatus.Running;
        emit TournamentStarted(t);
    }

    /// @notice Declare the field final. Registration and no-show removal both stop here.
    /// @dev This is the hinge of the whole design. confirmedCount feeds the place formula,
    ///      so it must stop moving at a single recorded moment, and finish() refuses until
    ///      it has. When that moment arrives is the frontend's decision, not the chain's.
    ///      Only while Running: before the start, withdraw() could still shrink the field,
    ///      and markNoShow() would never get a window in which it is allowed.
    function closeLateReg(uint32 t) external onlyDirector(t) {
        Tournament storage tn = tournaments[t];
        if (tn.status != TournamentStatus.Running) revert WrongStatus();
        if (!tn.lateRegOpen) revert LateRegHasClosed();
        tn.lateRegOpen = false;
        emit LateRegClosed(t, tn.confirmedCount);
    }

    function cancelTournament(uint32 t, string calldata reason) external {
        if (t >= tournamentCount) revert UnknownTournament();
        Tournament storage tn = tournaments[t];
        if (msg.sender != owner() && msg.sender != tn.director) revert NotDirector();
        _requireStatusIn(t, TournamentStatus.Registering, TournamentStatus.Running);
        tn.status = TournamentStatus.Cancelled;
        emit TournamentCancelled(t, reason);
    }

    // ---------------------------------------------------------- registration

    /// @notice Self-register for a tournament. Called by the player's own smart account.
    function register(uint32 t) external returns (uint16 entryIdx) {
        Tournament storage tn = tournaments[t];
        _requireStatusIn(t, TournamentStatus.Registering, TournamentStatus.Running);
        if (!tn.lateRegOpen) revert LateRegHasClosed();

        bytes32 player = registry.userIdOf(msg.sender);
        if (player == bytes32(0)) revert NotRegisteredPlayer();
        if (!registry.isActive(player)) revert PlayerInactive();
        Entry[] storage es = _entries[t];
        uint32 plus1 = _activeEntryPlus1[t][player];
        if (plus1 != 0) {
            entryIdx = uint16(plus1 - 1);
            Entry storage old = es[entryIdx];
            if (old.status != EntryStatus.Withdrawn && old.status != EntryStatus.NoShow) revert AlreadyEntered();
            old.registeredAt = uint64(block.timestamp);
            old.status = EntryStatus.Registered;
            tn.confirmedCount += 1;
            emit Registered(t, entryIdx, player);
            return entryIdx;
        }
        if (es.length >= type(uint16).max) revert FieldFull();
        entryIdx = uint16(es.length);
        es.push(
            Entry({
                player: player,
                registeredAt: uint64(block.timestamp),
                status: EntryStatus.Registered,
                elimPosPlus1: 0,
                eliminatedBy: NO_ELIMINATOR,
                knockouts: 0
            })
        );

        _activeEntryPlus1[t][player] = entryIdx + 1;
        tn.confirmedCount += 1;

        emit Registered(t, entryIdx, player);
    }

    /// @notice Withdraw before the tournament starts. Freezeout rules: no re-entry after.
    function withdraw(uint32 t) external {
        if (t >= tournamentCount) revert UnknownTournament();
        Tournament storage tn = tournaments[t];
        if (tn.status != TournamentStatus.Registering) revert WrongStatus();

        bytes32 player = registry.userIdOf(msg.sender);
        if (player == bytes32(0)) revert NotRegisteredPlayer();

        uint32 plus1 = _activeEntryPlus1[t][player];
        if (plus1 == 0) revert NoActiveEntry();
        uint16 entryIdx = uint16(plus1 - 1);
        Entry storage e = _entries[t][entryIdx];
        if (e.status != EntryStatus.Registered) revert NoActiveEntry();

        e.status = EntryStatus.Withdrawn;
        tn.confirmedCount -= 1;

        emit Withdrawn(t, entryIdx, player);
    }

    /// @notice Remove players who registered but never appeared.
    /// @dev Bounded on both sides. Play must have started, since nobody is a no-show before
    ///      cards are in the air; and the field must still be open, because removing an entry
    ///      after it is declared final would shift every derived place. How long to wait for
    ///      a late arrival is a judgement call, so it stays with the director, not the chain.
    function markNoShow(uint32 t, uint16[] calldata entryIdxs) external onlyDirector(t) {
        Tournament storage tn = tournaments[t];
        if (tn.status != TournamentStatus.Running) revert WrongStatus();
        if (!tn.lateRegOpen) revert LateRegHasClosed();

        uint256 n = entryIdxs.length;
        if (n == 0) revert EmptyBatch();

        Entry[] storage es = _entries[t];
        for (uint256 i; i < n; ++i) {
            uint16 idx = entryIdxs[i];
            if (idx >= es.length) revert BadEntryIndex();
            Entry storage e = es[idx];
            if (e.status != EntryStatus.Registered) revert EntryNotActive();
            // Someone credited with a knockout was at the table.
            if (e.knockouts != 0) revert HasKnockouts();
            // Someone has to win: removing this entry must leave at least one standing.
            // Without this, the last survivor could be removed and finish() could never succeed.
            if (uint256(tn.confirmedCount) < uint256(tn.eliminatedCount) + 2) revert WouldLeaveNoSurvivor();

            e.status = EntryStatus.NoShow;
            tn.confirmedCount -= 1;

            emit NoShowRemoved(t, idx, e.player);
        }
    }

    // --------------------------------------------------------- eliminations

    /// @notice Record eliminations in finishing order, worst finish first.
    /// @dev Takes an array because two players can bust on the same hand. Under TDA rules
    ///      the one who started the hand with more chips finishes higher, so the director
    ///      passes the shorter stack first. The tie is resolved at the table, where the
    ///      chip counts are known.
    function eliminate(uint32 t, Knockout[] calldata busts) external onlyDirector(t) {
        Tournament storage tn = tournaments[t];
        if (tn.status != TournamentStatus.Running) revert WrongStatus();

        uint256 n = busts.length;
        if (n == 0) revert EmptyBatch();

        Entry[] storage es = _entries[t];

        // Accumulate in memory and write the tournament slots once, not once per bust.
        bytes32 h = tn.orderHash;
        uint256 count = tn.eliminatedCount;

        for (uint256 i; i < n; ++i) {
            uint16 idx = busts[i].entryIdx;
            uint16 by = busts[i].by;
            if (idx >= es.length) revert BadEntryIndex();
            Entry storage e = es[idx];
            if (e.status != EntryStatus.Registered) revert EntryNotActive();

            if (by != NO_ELIMINATOR) {
                if (by == idx) revert SelfElimination();
                if (by >= es.length) revert BadEliminator();
                // The eliminator must have actually played. Already-eliminated is allowed:
                // in one hand A can bust to B and B to C, whatever order they are recorded in.
                EntryStatus bs = es[by].status;
                if (bs != EntryStatus.Registered && bs != EntryStatus.Eliminated) revert BadEliminator();
                es[by].knockouts += 1;
            }

            // Someone has to win: after this bust at least one entry must remain standing.
            if (count + 2 > tn.confirmedCount) revert WouldLeaveNoSurvivor();

            unchecked {
                ++count;
            }
            // The eliminator is folded in too, so knockouts are as tamper-evident as the order.
            h = keccak256(abi.encode(h, idx, by));

            e.status = EntryStatus.Eliminated;
            e.elimPosPlus1 = uint16(count);
            e.eliminatedBy = by;

            emit Eliminated(t, idx, e.player, uint16(count), by);
        }

        tn.orderHash = h;
        tn.eliminatedCount = uint16(count);
    }

    /// @notice Take back the most recent bust, to correct a mistake. Repeat to go further.
    /// @dev The running hash cannot be reversed, so the director supplies the value it had
    ///      before this bust; it is accepted only if folding the bust onto it gives the
    ///      current head. Undoing is on the record, and is impossible after finish().
    function undoElimination(uint32 t, uint16 entryIdx, bytes32 previousHash) external onlyDirector(t) {
        Tournament storage tn = tournaments[t];
        if (tn.status != TournamentStatus.Running) revert WrongStatus();
        uint16 count = tn.eliminatedCount;
        if (count == 0) revert NothingToUndo();

        Entry[] storage es = _entries[t];
        if (entryIdx >= es.length) revert BadEntryIndex();
        Entry storage e = es[entryIdx];
        if (e.elimPosPlus1 != count) revert NotLatestElimination();
        uint16 by = e.eliminatedBy;
        if (keccak256(abi.encode(previousHash, entryIdx, by)) != tn.orderHash) revert BadPreviousHash();

        if (by != NO_ELIMINATOR) es[by].knockouts -= 1;
        e.status = EntryStatus.Registered;
        e.elimPosPlus1 = 0;
        e.eliminatedBy = NO_ELIMINATOR;
        tn.orderHash = previousHash;
        tn.eliminatedCount = count - 1;

        emit EliminationUndone(t, entryIdx, e.player, count);
    }

    /// @notice Director seals the elimination order and publishes the local log's hash chain.
    function finish(uint32 t, bytes32 logRoot) external onlyDirector(t) {
        Tournament storage tn = tournaments[t];
        if (tn.status != TournamentStatus.Running) revert WrongStatus();
        if (tn.lateRegOpen) revert LateRegStillOpen();
        // Exactly one player left standing.
        if (uint256(tn.eliminatedCount) + 1 != tn.confirmedCount) revert NotFinished();

        tn.logRoot = logRoot;
        tn.status = TournamentStatus.Finished;
        emit ResultsFinalized(t, logRoot);
    }

    /// @notice Superuser validates and makes the result permanent.
    function lockResults(uint32 t) external onlyOwner {
        if (t >= tournamentCount) revert UnknownTournament();
        Tournament storage tn = tournaments[t];
        if (tn.status != TournamentStatus.Finished) revert WrongStatus();

        bytes32 hash = computeResultsHash(t);
        tn.resultsHash = hash;
        tn.status = TournamentStatus.Locked;
        emit ResultsLocked(t, hash, tn.logRoot);
    }

    /// @notice Publish a correction to a locked result.
    /// @dev Append-only by design. The original stands in the record beside the correction,
    ///      because a registry that silently rewrites itself is worse than one that admits
    ///      an error. Nothing here mutates the locked elimination order.
    function amend(uint32 t, bytes32 newResultsHash, string calldata reason) external onlyOwner {
        if (t >= tournamentCount) revert UnknownTournament();
        if (tournaments[t].status != TournamentStatus.Locked) revert WrongStatus();
        emit ResultsAmended(t, newResultsHash, reason);
    }

    // ----------------------------------------------------------------- views

    /// @notice Entry index of the player who knocked this entry out.
    /// @return NO_ELIMINATOR if nobody was credited, or the entry is still in.
    function eliminatorOf(uint32 t, uint16 entryIdx) external view returns (uint16) {
        if (entryIdx >= _entries[t].length) revert BadEntryIndex();
        return _entries[t][entryIdx].eliminatedBy;
    }

    /// @notice Finishing place for an entry, derived from the elimination order.
    /// @return 0 while the tournament is undecided, or for a withdrawn or no-show entry.
    function placeOf(uint32 t, uint16 entryIdx) public view returns (uint32) {
        if (t >= tournamentCount) revert UnknownTournament();
        Entry[] storage es = _entries[t];
        if (entryIdx >= es.length) revert BadEntryIndex();

        Tournament storage tn = tournaments[t];
        uint16 pos = es[entryIdx].elimPosPlus1;
        if (pos != 0) return tn.confirmedCount - (pos - 1);

        bool decided = tn.status == TournamentStatus.Finished || tn.status == TournamentStatus.Locked;
        if (decided && es[entryIdx].status == EntryStatus.Registered) return 1;
        return 0;
    }

    /// @notice One 32-byte commitment to the whole final standing.
    /// @dev The order itself is not stored. orderHash is folded forward on every bust, so a
    ///      client that replays the Eliminated events must arrive at the same value; any
    ///      reordering or omission changes it.
    function computeResultsHash(uint32 t) public view returns (bytes32) {
        Tournament storage tn = tournaments[t];
        return keccak256(abi.encode(t, tn.confirmedCount, tn.orderHash));
    }

    function entryCount(uint32 t) external view returns (uint256) {
        return _entries[t].length;
    }

    function entryAt(uint32 t, uint16 entryIdx) external view returns (Entry memory) {
        if (entryIdx >= _entries[t].length) revert BadEntryIndex();
        return _entries[t][entryIdx];
    }

    function allEntries(uint32 t) external view returns (Entry[] memory) {
        return _entries[t];
    }

    /// @notice The player's entry that is still in the tournament, if any.
    /// @return found False once the player has withdrawn, been removed or been eliminated.
    /// @return entryIdx The entry index, or 0 when not found.
    function activeEntryOf(uint32 t, bytes32 player) external view returns (bool found, uint16 entryIdx) {
        uint32 plus1 = _activeEntryPlus1[t][player];
        if (plus1 == 0) return (false, 0);
        entryIdx = uint16(plus1 - 1);
        // The mapping is never cleared, so the entry's own status decides.
        if (_entries[t][entryIdx].status != EntryStatus.Registered) return (false, 0);
        return (true, entryIdx);
    }

    // -------------------------------------------------------------- internal

    function _requireStatusIn(uint32 t, TournamentStatus a, TournamentStatus b) internal view {
        if (t >= tournamentCount) revert UnknownTournament();
        TournamentStatus s = tournaments[t].status;
        if (s != a && s != b) revert WrongStatus();
    }
}
