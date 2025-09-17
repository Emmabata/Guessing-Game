# 🎮 Real-Time Guessing Game

A fun multiplayer guessing game built with **Node.js**, **Express**, and **Socket.IO**.  
Players join a chat-style interface, take turns guessing answers to questions set by the Game Master, and compete for points in real time.

---

## ✨ Features

- **Chat-like interface** for gameplay
- **Game Master** can create and manage sessions
- **Players** can join with a room code
- Session lobby shows:
  - Number of connected players
  - Player names, scores, and who is the master (👑)
- **Game rules**:
  - At least **3 players** required to start
  - Game Master sets a **question & answer**
  - Each player gets **3 attempts** per round
  - Round ends if:
    - A player answers correctly → +10 points
    - Or the timer (default 60s) expires → reveal answer, no points
  - Game Master stays in control for a fixed number of rounds (configurable, e.g., 10)
  - After rounds are exhausted → **master rotates** to the next player
- Session is automatically deleted when all players leave

---

## 🛠️ Tech Stack

- **Backend**: Node.js, Express
- **Realtime**: Socket.IO
- **Frontend**: Vanilla JS, HTML, CSS (served from `/public`)
- **Deployment**: Render (Web Service)

---

## 🚀 Getting Started

### 1. Clone the repo
```bash
git clone https://github.com/Emmabata/Guessing-Game.git
cd Guessing-Game

