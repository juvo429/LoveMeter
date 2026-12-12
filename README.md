# CompatibilityMeter

Two-player realtime compatibility game using 15 hearts, **100% free** on **Firebase Realtime Database (Spark plan)** + **Vercel (Hobby plan)**.

## Files in this project

- `index.html` — App shell & fonts (`Fredoka` + `Nunito`)
- `styles.css` — Exact desktop & mobile design
- `app.js` — Multiplayer game logic & Firebase Realtime Database sync
- `questions.js` — Paste your Yes/No questions here
- `firebase-config.js` — Paste your free Firebase config here
- `mascot.png` — Hand-drawn heart mascot

---

## 1. Set up Firebase Realtime Database (100% Free, No Card Needed)

1. Go to [Firebase Console](https://console.firebase.google.com/) and click **Create a project** (Spark / Free plan).
2. In the left sidebar, go to **Build → Realtime Database** → **Create Database**.
3. Pick a region and start in **Test mode** (or set the rules below so rooms & scoreboard can read/write):
   ```json
   {
     "rules": {
       "rooms": {
         "$roomCode": {
           ".read": true,
           ".write": true
         }
       },
       "scoreboard": {
         ".read": true,
         ".write": true,
         ".indexOn": ["count"]
       }
     }
   }
   ```
4. Click the gear icon (**Project settings**) → scroll to **Your apps** → click the web icon (`</>`).
5. Copy the `firebaseConfig` object and paste it into `firebase-config.js`.

---

## 2. Add Your Questions

Open `questions.js` and paste your questions inside `window.LOVEMETER_QUESTIONS`:

```js
window.LOVEMETER_QUESTIONS = [
  "Your first question?",
  "Your second question?"
];
```

---

## 3. Deploy for Free on Vercel (via VS Code + GitHub)

1. Copy all files in this folder into your GitHub repo folder in VS Code.
2. Commit and push to GitHub.
3. Go to [Vercel](https://vercel.com/) → **Add New Project** → import your GitHub repository → click **Deploy** (Framework Preset: **Other**, no build command needed).
4. Share your live `https://your-app.vercel.app` link and play on two separate phones!
