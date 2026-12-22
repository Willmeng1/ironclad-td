# Ironclad TD · Private submission checklist

## Before the review

1. Deploy the web client, privacy.html, server.js, account-store.js and the existing room and simulation files together. Keep the production DATABASE_URL configured on Render. Build the iOS app with the matching client.
2. Open https://ironclad-td.onrender.com/privacy in a signed-out browser. Verify the policy, contact address and deletion instructions. Use this URL for the Privacy Policy URL in App Store Connect. Confirm your provider settings, retention practices and App Privacy disclosures match the policy.
3. In a private interactive Terminal, open the project directory and run `npm run review:create` once. It checks the production policy and database configuration before registering a new player, saving review progress and verifying a fresh login. Running it again creates a different account.
4. Store the generated username and password in a password manager. Use the private sign-in fields in App Store Connect under App Review Information. Keep credentials out of public descriptions, screenshots, source files and build logs.
5. Check the credentials on the submitted build. Keep the account active and the backend available through the review. Test deletion on a different disposable account. If the reviewer deletes the main profile, generate a replacement and update App Review Information before another submission.

## Suggested App Review notes

Choose Login on the welcome screen and use the supplied credentials. This is a normal game account with all 15 stages available, 10 unlocked towers, 5,000 gems and 30,000 coins for upgrades. Select Play, then Solo to try a stage. Inventory lets you change towers.

For co-op, use a second device or open https://ironclad-td.onrender.com in a second browser and choose Play as Guest. On the first device, choose Play, Multiplayer, then Create Code. On the second device, choose Play, Multiplayer, enter the five-character code and select Join. Both players tap Ready, vote for Stage 1 and ready up for each wave. Stage choices depend on the least advanced player.

Privacy Policy is available before login and from Settings. Signed-in players can choose Settings, Delete Account, Continue, then enter their current password and select Delete Permanently. This removes that account and its cloud progress. A separate account can be created through Sign Up to test deletion without losing the supplied review progress.
