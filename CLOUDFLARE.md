# Deploy RT Food Portal to Cloudflare

The production app uses Cloudflare Pages, Pages Functions, and a private R2 Standard bucket. The existing admin dashboard edits the live menu, reviews payment proofs, and clears orders. Each order is a separate JSON object. The Windows checkout can continue running until cutover.

## 1. Connect the source repository

Use the public `rt-food-portal` source repository. Keep the live `data/` folder, screenshots, backups, Chrome profiles, and secrets outside Git. If you are setting up a new copy of this repository from scratch, these commands stage the portal source explicitly.

```powershell
Set-Location 'F:\scratch\rt-food-portal'
npm.cmd ci
npm.cmd test
gh auth status
git init -b main
git add -- .gitignore .dev.vars.example README.md CLOUDFLARE.md package.json package-lock.json server.js start-portal.ps1 wrangler.toml public functions lib tests scripts/r2-data.js
git diff --cached --name-only
git commit -m "Prepare RT Food Portal for Cloudflare"
gh repo create rt-food-portal --public --source . --remote origin --push
```

If you already created the empty GitHub repository, set `origin` to its URL and push `main` instead of running `gh repo create` again. Cloudflare's GitHub installer needs **Only select repositories** with the portal repository selected. In Cloudflare, use the account-level **Workers & Pages** area. [GitHub CLI authentication](https://cli.github.com/manual/gh_auth_login) · [Cloudflare GitHub integration](https://developers.cloudflare.com/pages/configuration/git-integration/github-integration/)

## 2. Create private storage

1. In Cloudflare, open **Storage & databases → R2 → Overview**. Complete the R2 checkout when ready to approve usage-based billing. R2 Standard has a monthly free allowance. Keep Workers on Free.
2. Create a Standard bucket named `rt-food-portal-data`. Wrangler can create it with the commands below after you enable R2.
3. In the bucket settings, keep the **Public Development URL** disabled and leave **Custom Domains** empty. The Pages Function uses the `PORTAL_DATA` binding in `wrangler.toml`.
4. Optionally create a lifecycle rule limited to the `auth/` prefix to expire old sessions and login counters. Sessions expire after 24 hours in the app.

```powershell
npx.cmd wrangler login
npx.cmd wrangler whoami
npx.cmd wrangler r2 bucket create rt-food-portal-data
# Optional. This rule applies only to auth objects.
npx.cmd wrangler r2 bucket lifecycle add rt-food-portal-data expire-auth 'auth/' --expire-days 2
```

[R2 checkout](https://developers.cloudflare.com/r2/get-started/) · [Pricing](https://developers.cloudflare.com/r2/pricing/) · [Private buckets](https://developers.cloudflare.com/r2/buckets/public-buckets/) · [R2 CLI](https://developers.cloudflare.com/r2/reference/wrangler-commands/)

## 3. Deploy the Pages project

In **Workers & Pages → Create application**, continue to **Pages** and choose **Import an existing Git repository**. Select the portal repository.

| Setting | Value |
| --- | --- |
| Project name | `rt-food-portal` |
| Production branch | `main` |
| Framework preset | None |
| Build command | `npm test` |
| Build output directory | `public` |
| Root directory | Repository root |
| Build variable | `NODE_VERSION=24` |

In **Pages project → Settings → Variables and Secrets**, add `ADMIN_USER` and `ADMIN_PASSWORD` to **Production** as secrets. Use a unique generated password of at least 16 characters. Redeploy after saving these settings. With `PORTAL_READ_ONLY = "true"`, you can verify the imported menu and review existing orders while checkout and admin changes are paused. The assigned `.pages.dev` hostname is available for verification before you attach the custom domain.

For an optional preview branch, provision `rt-food-portal-preview` and preview-only secrets before deploying to it. Use synthetic data there. The local Wrangler preview works without a remote preview bucket. [Pages Git setup](https://developers.cloudflare.com/pages/get-started/git-integration/) · [Build settings](https://developers.cloudflare.com/pages/configuration/build-configuration/) · [Secrets and bindings](https://developers.cloudflare.com/pages/functions/bindings/)

## 4. Back up and import the Windows data

Check the source first. This command reads files without contacting Cloudflare.

```powershell
npm.cmd run data:r2 -- check .\data
```

In **R2 → Overview → Manage API Tokens**, create an **Object Read & Write** S3 credential scoped to `rt-food-portal-data`. These credentials are for the transfer script on your PC. Enter them in PowerShell prompts.

```powershell
$env:R2_ACCOUNT_ID = Read-Host 'Cloudflare account ID'
$env:R2_ACCESS_KEY_ID = Read-Host 'R2 S3 access key ID'
$r2TransferSecret = Read-Host 'R2 S3 secret access key' -AsSecureString
$env:R2_SECRET_ACCESS_KEY = [pscredential]::new('r2', $r2TransferSecret).GetNetworkCredential().Password
```

For the final snapshot, pause public intake and admin edits on the Windows installation. If you are using the dedicated Tailscale listener on port 10000, verify it with `tailscale funnel status`, then disable only that mapping for the cutover with `tailscale funnel --bg --https=10000 off`. Close the old admin page and let any in-flight requests finish before the copy. Choose a private backup folder on encrypted storage when prompted.

```powershell
$portalBackupRoot = Read-Host 'Existing private backup folder'
$portalSnapshot = Join-Path $portalBackupRoot ('rt-food-local-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
Copy-Item -LiteralPath .\data -Destination $portalSnapshot -Recurse -ErrorAction Stop
Get-ChildItem -LiteralPath $portalSnapshot -File -Recurse |
  Get-FileHash -Algorithm SHA256 |
  Export-Csv -LiteralPath ($portalSnapshot + '.sha256.csv') -NoTypeInformation

npm.cmd run data:r2 -- import "$portalSnapshot"
npm.cmd run data:r2 -- verify "$portalSnapshot"
```

The importer copies the menu and binary screenshots, splits the order array by order ID, and reads the objects back. An import retry accepts matching objects and stops if an existing object differs. If the Windows menu changed after a menu-only preview, verify the difference and update the preview menu to match the final snapshot before retrying. Verify the transferred counts at the `.pages.dev` hostname. Sign in at `/admin`, confirm the correct menu and order count, and open an existing payment proof. In a private browser window, the same proof API URL should return `401`. [R2 transfer credentials](https://developers.cloudflare.com/r2/get-started/s3/) · [Tailscale Funnel](https://tailscale.com/docs/reference/tailscale-cli/funnel)

## 5. Add the Namecheap subdomain

1. In Cloudflare, open **Workers & Pages → rt-food-portal → Custom domains → Set up a custom domain**. Enter `foodportal.hassanradwan.me` and continue.
2. In Namecheap, open **Domain List → Manage hassanradwan.me → Advanced DNS → Host Records → Add New Record**.
3. Choose **CNAME Record**. Set **Host** to `foodportal`, **Value** to your actual assigned Pages hostname, for example `rt-food-portal.pages.dev`, and **TTL** to **Automatic**. Save.
4. Wait for the Pages custom domain to show **Active**. Open `https://foodportal.hassanradwan.me/` and `https://foodportal.hassanradwan.me/admin`. Check HTTPS, the menu, order review, and private proof access. Once the final snapshot is verified and Windows ordering is paused, set `PORTAL_READ_ONLY = "false"` in `wrangler.toml` and deploy. Check checkout before sharing the new link.

Add the one `foodportal` record. Keep your current nameservers, GitHub Pages records, and mail records in place. The Cloudflare **Select a plan for hassanradwan.me** screen belongs to DNS-zone onboarding. [Pages custom subdomains on external DNS](https://developers.cloudflare.com/pages/configuration/custom-domains/) · [Namecheap CNAME setup](https://www.namecheap.com/support/knowledgebase/article.aspx/9646/2237/how-to-create-a-cname-record-for-your-domain/)

## Future code and menu updates

- **Code:** Use the local checkout with an authenticated GitHub CLI or Git credential helper. Push approved code changes to `main` to trigger the Pages deployment. Cloudflare's GitHub installation handles deployments automatically.
- **Menu:** Use **Admin → Manage menu → Save menu changes**, or the same authenticated admin API. No code build is needed.
- **Optional local sign-in for Codex:** On Windows, save the portal administrator login once under the same Windows account that runs Codex. PowerShell encrypts the saved credential for this user on this PC. The credential gives access to the full portal admin interface. Keep it outside Git and enter the password only in the prompt.

```powershell
$portalCredential = Get-Credential -Message 'RT Food Portal administrator'
$portalCredential | Export-Clixml -LiteralPath (Join-Path $env:LOCALAPPDATA 'RTFoodPortal-admin.credential.xml')
```

[Windows credential encryption](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.utility/export-clixml#example-3-encrypt-an-exported-credential-object-on-windows)

## Local development and recovery

To run the Cloudflare runtime locally, create `.dev.vars` from `.dev.vars.example`, seed the local menu, and start Wrangler.

```powershell
Copy-Item .\.dev.vars.example .\.dev.vars
npx.cmd wrangler r2 object put 'rt-food-portal-preview/menu.json' --file .\data\menu.json --content-type application/json --local
npm.cmd run dev:cloud
```

For backups, use `npm.cmd run data:r2 -- export "<new-private-folder>"` with an R2 Object Read Only credential. The export verifies the objects it copied. Retry in a quiet window if live changes make verification fail. Before a host rollback, set `PORTAL_READ_ONLY = "true"` in the production section of `wrangler.toml` and deploy that setting. Verify writes are paused, then export to a fresh folder. To boot the Windows server on that data, point `DATA_DIR` to the verified folder and start it with your configured administrator credentials. Reopen the dedicated Funnel mapping only after checking the restored app. Keep the old Windows dataset and cloud backup.

For a code rollback, use **Pages → Deployments → Rollback to this deployment**. Production data in R2 is backed up and restored separately. [Local R2 development](https://developers.cloudflare.com/r2/local-development/) · [Pages rollbacks](https://developers.cloudflare.com/pages/configuration/rollbacks/)
