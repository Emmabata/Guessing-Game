require('dotenv').config()
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const crypto = require("crypto");


const app = express();
const server = http.createServer(app)
const io = new Server(server, {cors: {origin: '*'}});

app.use(express.static('public'));
const port = process.env.PORT || 3000


/**
* In-memory sessions: Map<roomCode, Session>
* Session = {
* code, state: 'waiting'|'running'|'ended',
* masterId, masterName,
* question, answerOriginal, answerNormalized,
* players: Map<socketId, { name, score, attempts, isMaster }>,
* order: string[] (join order, socketIds),
* winnerId: string|null,
* timer: NodeJS.Timeout|null,
* expiresAt: number|null,
* createdAt: number
* }
*/

// creates a map object to store all sessions
const sessions = new Map();
// function to generate room/game pass code
const gencode = () => crypto.randomBytes(3).toString('hex').toUpperCase();
//normalize and convert to lowercase the answer inputs
const normalize = (s) => String(s).trim().toLowerCase();

// get players view For public broadcast: list names & scores only
function getPlayersView(session) {
    const players = [];
    for(const[sid, p] of session.players.entries()){
        players.push({ id: sid, name: p.name, score: p.score, isMaster: p.isMaster });
    }
    return players;
}


//A "summary packet” of the game session that’s safe to send to all clients and update any changes.
function broadcastSession(session) {
    const payload = {
        code: session.code,
        state: session.state,
        masterId: session.masterId,
        masterName: session.masterName,
        players: getPlayersView(session),
        canJoin: session.state !== "running",
        expiresAt: session.expiresAt,
        winnerId: session.winnerId || null,
        roundsRemaining: session.roundsRemaining ?? null, 
    };
    io.to(session.code).emit('session:update', payload);
}


//end Game Function(takes object for either "win/null" or "timeout")
function endGame(session, {winnerId = null, reason = 'timeout'}) {
    if(session.timer) {
        clearTimeout(session.timer);
        session.timer = null
    }
//Mark the winner (if any) inside the session.
// Set the game’s state to "ended".
    session.winnerId = winnerId;
    session.state = 'ended';

// Assign points if winner
if(winnerId && session.players.has(winnerId)) {
    session.players.get(winnerId).score += 10;
} 
//Decrement roundsRemaining
if (typeof session.roundsRemaining === 'number') {
    session.roundsRemaining = Math.max(0, session.roundsRemaining - 1);
}

//Announce Result
io.to(session.code).emit('game:ended', {
    reason, // 'win' | 'timeout'
    winnerId,
    winnerName: winnerId ? session.players.get(winnerId)?.name : null,
    answer: session.answerOriginal,
    scoreboard: getPlayersView(session),
    masterId: session.masterId,   
    masterName: session.masterName,
    roundsRemaining: session.roundsRemaining,
});

// Rotate game master to the next player
//Rotate ONLY when the master's question quota is exhausted
    const shouldRotate = typeof session.roundsRemaining === 'number' && session.roundsRemaining === 0;
    if (shouldRotate) {
        rotateMaster(session);
    // Reset for next master's run
        session.roundsRemaining = null;
    }


// Reset round fields and go back to waiting
    session.question = null;
    session.answerOriginal = null;
    session.answerNormalized = null;
    session.expiresAt = null;
    session.winnerId = null;
    for (const p of session.players.values()) p.attempts = 0;
    session.state = 'waiting';

    broadcastSession(session);
}


// Rotate game master to the next player
function rotateMaster(session) {
    const currentIdx = session.order.indexOf(session.masterId);
// Clear current master flag if still present
    if(session.players.has(session.masterId)) {
        session.players.get(session.masterId).isMaster = false;
    }
    for (let i = 1; i <= session.order.length; i++) {
        const nextId = session.order[(currentIdx + i) % session.order.length];
        if (session.players.has(nextId)) {
            session.masterId = nextId;
            session.masterName = session.players.get(nextId).name;
            session.players.get(nextId).isMaster = true;
            return;
        }
    }
    // If nobody found (empty), leave as-is; cleanup will delete session.
}


io.on('connection', (socket) => {
    console.log('connected', socket.id);

//Create session” handler
    socket.on('session:create', ({ nickname }, cb) => {
    const code = gencode();
    const session = {
        code,
        state: 'waiting',
        masterId: socket.id,
        masterName: nickname || 'Game Master',
        question: null,
        answerOriginal: null,
        answerNormalized: null,
        players: new Map(),
        order: [],
        winnerId: null,
        timer: null,
        expiresAt: null,
        createdAt: Date.now(),
        roundsRemaining: null,
    };

    // Add creator as player (master cannot guess later)
    session.players.set(socket.id, { name: session.masterName, score: 0, attempts: 0, isMaster: true });
    session.order.push(socket.id);

    sessions.set(code, session);
    socket.join(code);

    cb?.({ ok: true, code, youAreMaster: true, masterName: session.masterName });
    broadcastSession(session);
    });


//Listens for when a client emits session:join (trying to join a room) then callback to send a reply back to that specific client.
    socket.on('session:join', ({ code, nickname }, cb) => {
//f the room code doesn’t exist → send back an error to the client and If the game is already running, new players cannot join.
    const session = sessions.get(String(code).trim().toUpperCase());
    if (!session) return cb?.({ ok: false, error: 'Session not found' });
    if (session.state === 'running') return cb?.({ ok: false, error: 'Game in progress. Please wait.' });


//Adds this socket (the player’s live connection) into the Socket.IO room for that session.
    socket.join(session.code);
//Adds this player into the session’s players map.
    session.players.set(socket.id, { 
        name: nickname || 'Player', 
        score: 0, attempts: 0, 
        isMaster: false 
    });
//Save their socket.id in the order array and used later to rotate the game master fairly.
    session.order.push(socket.id);

    //Reply back to the new player confirming they joined successfully.
    cb?.({ ok: true, code: session.code, youAreMaster: false, masterName: session.masterName });

//Broadcast a system message to everyone in the room:
    io.to(session.code).emit('system:message', `${nickname} joined the session.`);

//Sends out a fresh session snapshot to all players - player count, list of names, scores...
    broadcastSession(session);
    });


//This listens for the event master:setQuestion, with payload and Looks up the session by its code If the room doesn’t exist → send back error.
    socket.on('master:setQuestion', ({ code, question, answer }, cb) => {
    const session = sessions.get(String(code).trim().toUpperCase());
    if (!session) return cb?.({ ok: false, error: 'Session not found' });

//Only the current game master’s socket is allowed to set the question throws error otherwise. and The master can only set a question when the game is in the lobby (waiting state).
    if (socket.id !== session.masterId) return cb?.({ ok: false, error: 'Only the game master can set the question' });
    if (session.state !== 'waiting') return cb?.({ ok: false, error: 'Cannot set question now' });

//Save the question and answer into the session and normalize all in lowercase to be compared fairly.
    session.question = String(question || '').trim();
    session.answerOriginal = String(answer || '').trim();
    session.answerNormalized = normalize(session.answerOriginal);

//Acknowledge back to the master: question saved.
    cb?.({ ok: true });

//Broadcast a system message to everyone in the room and inform players the master is done preparing questions    
    io.to(session.code).emit('system:message', `Master set a question. Waiting to start…`);
//Refresh the session snapshot for all players (so their UIs show updated state, master controls,
    broadcastSession(session);
    });


//THIS IS THE START GAME FLOW

//Runs when the game master clicks “Start Game”, gets the room code, time duration and return a success or error call back.
    socket.on('master:startGame', ({ code, durationSec = 60, numRounds }, cb) => {
//safety check
//Make sure the room exists and only the current master can start
    const session = sessions.get(String(code).trim().toUpperCase());
    if (!session) return cb?.({ ok: false, error: 'Session not found' });
    if (socket.id !== session.masterId) return cb?.({ ok: false, error: 'Only the game master can start the game' });
    if (session.state !== 'waiting') return cb?.({ ok: false, error: 'Game already started or ending' });

    // Must have more than two players total (>=3) before start
    if (session.players.size < 3) return cb?.({ ok: false, error: 'Need at least 3 players to start' });
    if (!session.question || !session.answerNormalized) return cb?.({ ok: false, error: 'Set question & answer first' });

    if (session.roundsRemaining == null) {
    const n = Number.isInteger(numRounds) && numRounds > 0 ? numRounds : 3;
    session.roundsRemaining = n;
    }

    session.state = 'running';
    session.expiresAt = Date.now() + durationSec * 1000;
    for (const p of session.players.values()) p.attempts = 0; // reset attempts

    // prevent joins while running via state check in join handler
    io.to(session.code).emit('game:started', {
        question: session.question,
        durationSec,
        expiresAt: session.expiresAt,
        masterId: session.masterId, 
        masterName: session.masterName,
        roundsRemaining: session.roundsRemaining,
    });
        broadcastSession(session);

        // Timeout handler
    session.timer = setTimeout(() => {
        // If nobody has won yet, timeout ends the game
        const fresh = sessions.get(session.code);
        if (fresh && fresh.state === 'running') {
            endGame(fresh, { winnerId: null, reason: 'timeout' });
        }
    }, durationSec * 1000);

        cb?.({ ok: true });
    });


socket.on('player:guess', ({ code, guess }, cb) => {
    const session = sessions.get(String(code).trim().toUpperCase());
    if (!session) return cb?.({ ok: false, error: 'Session not found' });
    if (session.state !== 'running') return cb?.({ ok: false, error: 'Game is not running' });
    const player = session.players.get(socket.id);
    if (!player) return cb?.({ ok: false, error: 'You are not in this session' });
    if (player.isMaster) return cb?.({ ok: false, error: 'Game master cannot guess' });

    if (player.attempts >= 3) return cb?.({ ok: false, error: 'No attempts left' });

    player.attempts += 1;
    const correct = normalize(guess) === session.answerNormalized;

    if (correct) {
        cb?.({ ok: true, correct: true, attemptsLeft: 3 - player.attempts });
        io.to(session.code).emit('system:message', `${player.name} guessed correctly!`);
        // End game immediately, lock further guesses
        endGame(session, { winnerId: socket.id, reason: 'win' });
        return;
    }

        const attemptsLeft = 3 - player.attempts;
        cb?.({ ok: true, correct: false, attemptsLeft });

        if (attemptsLeft === 0) {
        io.to(socket.id).emit('system:message', `No attempts left.`);
        }
    });

    socket.on('disconnect', () => {
    // Remove player from any session they belonged to
    for (const session of sessions.values()) {
    if (session.players.has(socket.id)) {
        const wasMaster = socket.id === session.masterId;

        session.players.delete(socket.id);
        session.order = session.order.filter((id) => id !== socket.id);

        // If empty, delete session fully
    if (session.players.size === 0) {
        if (session.timer) clearTimeout(session.timer);
        sessions.delete(session.code);
        return;
        }

        // If master left while waiting or ended → rotate master immediately
        if (wasMaster && session.state !== 'running') {
            rotateMaster(session);
        }

        io.to(session.code).emit('system:message', `A player left the session.`);
        broadcastSession(session);
        break;
        }
    }
    });

})

server.listen(port, () => {
    console.log(`Server is running on http://localhost:${port}`);
    
})
