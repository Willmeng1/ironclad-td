// Run privately after deployment. No special login path or persistent admin role.
import { randomBytes, randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";

const origin = "https://ironclad-td.onrender.com";
export function reviewSave() {
  const clearedStages = Array.from({ length: 14 }, (_, i) => i + 1);
  const unlocked = ["dart", "ice", "spark", "sniper", "venom", "bank", "tesla", "ember", "power", "barracks"];
  return {
    towerVersion: 2, playerLevel: 34, xp: 0, gems: 5000, metaCoins: 30000,
    unlocked, loadout: ["dart", "ice", "spark", "sniper", "bank"],
    towerLevels: Object.fromEntries(unlocked.map(id => [id, 5])),
    clearedStages, stageStars: Object.fromEntries(clearedStages.map(n => [n, 2])),
    dailyRewards: {}, mobIndex: [], rewardedMobs: [], rewardedMobCategories: [], redeemedCodes: [],
  };
}

export async function provisionReviewAccount(request, onCreated) {
  const username = "Review" + randomBytes(5).toString("hex");
  const password = randomBytes(18).toString("base64url");
  const created = await request("signup", { username, password });
  if (!created.token || created.username !== username) throw Error("Signup could not be confirmed.");
  onCreated({ username, password });
  if (!created.profileId || created.saveData?.revision !== 0) throw Error("Check the server version before submitting.");
  const saveData = reviewSave();
  await request("save", { revision: 0, operation: randomUUID(), saveData }, created.token);
  const login = await request("login", { username, password });
  const saved = login.saveData;
  if (login.profileId !== created.profileId || !login.token || saved?.revision !== 1 ||
      !saved.clearedStages?.includes(14) || saved.unlocked?.length !== saveData.unlocked.length ||
      saved.gems !== saveData.gems || saved.metaCoins !== saveData.metaCoins) {
    throw Error("The review profile failed verification. Do not submit these credentials yet.");
  }
}

async function run() {
  if (!process.stdout.isTTY) throw Error("Run in a private interactive terminal so credentials do not enter logs.");
  const policy = await fetch(origin + "/privacy", { redirect:"error", signal:AbortSignal.timeout(90000) });
  if (!policy.ok || policy.headers.get("X-Ironclad-Accounts") !== "persistent" ||
      !(await policy.text()).includes("Privacy Policy · Ironclad TD")) {
    throw Error("Deploy the new policy and connect the server to the production database first.");
  }
  await provisionReviewAccount(async (route, body, token) => {
    const response = await fetch(origin + "/api/auth/" + route, {
      method:"POST", redirect:"error", signal:AbortSignal.timeout(30000),
      headers: { "Content-Type":"application/json", ...(token ? {Authorization:"Bearer " + token} : {}) },
      body:JSON.stringify(body),
    });
    if (!response.ok) throw Error("Review account " + route + " failed (HTTP " + response.status + ").");
    return response.json();
  }, ({username,password}) => {
    console.log("Private App Review credentials. Store these in your password manager.");
    console.log("Username   " + username);
    console.log("Password   " + password);
  });
  console.log("Verified sign-in and saved progress. Use the private App Review Information fields in App Store Connect.");
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run().catch(error => { console.error(error.message); process.exitCode = 1; });
}
