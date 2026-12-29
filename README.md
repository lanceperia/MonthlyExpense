# Monthly Expense Tracker

A personal expense tracking web app built with vanilla JavaScript and Firebase. Tracks credit card and cash purchases, groups them by billing cycle, and provides monthly/yearly spending summaries.

## Features

- **Google Sign-In** — one configured admin manages the tracker. Invited Google accounts can browse the full tracker in read-only mode.
- **SOA Billing Cycles** — purchases are attributed to billing months based on each bank's Statement of Account (SOA) date, mimicking credit card billing
- **Monthly View** — grouped by bank and category, sortable columns, expandable rows for multiple transactions
- **Bank Summary** — per-month overview of each bank's total, actual SOA amount, and paid status with sortable columns
- **Summary View** — yearly spending breakdown with pie chart (by category) and totals by bank/category
- **Recurring Expenses** — (optional) configure monthly recurring charges (subscriptions, mortgages) that auto-generate on app open
- **Budget Tracking** — set a default monthly budget with per-month overrides; shows remaining/overspent

## Setup

1. In Firebase Console, open the project configured in `app.js`. Under **Authentication → Users**, find the Google email you use for this tracker and copy its **User UID**. Use the account that owns the existing expenses.
2. Review **Firestore Database → Rules**. The included `firestore.rules` is shared with TradingJournal in `tradingjournal-42927`. Keep the dedicated journal rule when publishing changes. Never add `journal` to `trackerCollection()`, since that would expose trades and capital to expense viewers. Each verified Google account can access only its own journal. If this database serves other apps, merge their collection-specific rules and remove overlapping grants on tracker paths. Firebase combines matching allow rules. A broad existing grant can override invite restrictions.
3. Publish the reviewed rules from the Rules tab. The tracker rules protect the admin configuration from client writes. Then use **Firestore Database → Data** to create collection `expenseSharing`, document `config`, and string field `ownerUid` with your UID. Check an existing config before editing it.
4. Serve the updated static files through your existing host and open the tracker with your Google account. Your existing records are loaded from their original location.
5. Open **Settings → Features → Share tracker**. Enter the viewer’s Google email, select **Grant access**, and send them the regular hosted tracker link. **Revoke** removes the viewer’s access.

Invited viewers use the same Monthly, Summary, Recurring and Loans views as the admin, including household commitments, overspending, recorded purchases, statements and saved archives. Refreshing loads the latest records. Only the admin can change records, settings and invitations or generate recurring purchases.

The tracker requires a successful server load before creating defaults or generating recurring purchases. Settings, bank statements, and loan payment changes are checked against the latest saved fields. If a conflict occurs, reload before editing again.

## Usage

### Adding Purchases

Click **+ Add Purchase** in the header. Select a bank, category, date, and amount. For the "Others" category, you can specify a custom description.

### SOA Billing Logic

Each bank has an SOA date (day of month). A purchase made on or after that day is attributed to the *next* month's billing cycle. For example, with BPI (SOA date 15), a purchase on June 20 counts toward July's bill. Cash (SOA date 0) always uses the calendar month.

### Monthly Navigation

Use the left/right arrows to browse billing months. Click **Today** to jump back to the current month. The budget panel shows your budget, total spent, and remaining balance.

**Remaining** is the selected budget minus **Total spent**, which includes household allocations and recorded purchases. A negative **Payment** reduces Total spent and increases Remaining in the entry's SOA billing month. Positive **Payment** entries have no effect on the monthly budget. Yearly summaries and CSV exports exclude all **Payment** entries.

Grocery counts its full ₱15,000 allocation until the 15th of the selected billing month. Purchases use that allocation without being counted twice. Spending above ₱15,000 keeps increasing Total spent. At local midnight on the cutoff, only unused grocery money returns to that billing month's Remaining. December 2026 releases December 15, 2026, because the December billing cycle covers prior-month spending. An open monthly view refreshes automatically at cutoff. Reopening or navigating also recalculates it. The next month's budget does not increase. Purchases still follow bank SOA rules.

The budget panel shows **Total budget**, **Total spent**, and **Remaining/Overspent**. Total spent includes the full grocery allocation until release and other household commitments, rather than displaying separate actual-spending and reservation figures. Bank Summary totals contain recorded card purchases only; they exclude unused allocations and cash.

The grocery row's **Status** shows **Available to spend**, the unused portion of its ₱15,000 allocation, for tracking only. It also shows the automatic release date or a finished-cycle note. There is no manual release button. Overspending is shown separately and continues to increase Total spent.

### Bank Summary

Below the budget panel, a summary table shows each billable bank (excludes Cash) for the current month:

- **Total** — computed total of all non-payment purchases for that bank
- **SOA** — the actual amount from your Statement of Account (entered manually)
- **Paid** — whether you've already paid this bank's bill

Click the edit button on any row to update the SOA amount and paid status. Data is saved per bank per month.

### Summary

Switch to the **Summary** tab to see yearly totals broken down by category (pie chart) and by bank. Use the year dropdown to view different years.

Click **Download CSV** to download `expense-report-YYYY.csv` for the selected year. The report includes the annual total, all 12 monthly totals, totals by bank and category, and individual transactions. It follows SOA billing years (so a late-December card purchase may appear in the following year's report) and excludes **Payment** card repayments, matching the Summary view. All amounts are in PHP. Years without expenses produce a report with zero totals and no transactions. The CSV opens in Excel or other spreadsheet apps.

Under **Summary → Archived reports**, upload an annual CSV exported by the tracker (up to 1 MB). Review the year, total, and transactions, then choose **Save archive**. Saved snapshots use the original billing periods and are available under your Google account. Saving a different CSV for an archived year prompts for replacement. Archives live in `users/{uid}/annualReports/{year}` and require owner read/write permission in Firestore.

Open **Summary → Deletion preview** to review the current purchase counts by billing year, including card repayments, optional bank statement records, and the records kept in a reset. Opening the preview only reads data.

### Settings

Click the gear icon to access settings:

- **Features** — enable/disable the Recurring Expenses tab
- **Budget** — set a default monthly budget or override for the current month
- **Categories** — add or remove expense categories
- **Banks** — add or remove banks (each with an SOA date)

### Recurring Expenses

Enable via Settings > Features > "Enable Recurring Expenses". Then switch to the **Recurring** tab to configure templates:

- **Bank** — which bank/card is charged
- **Category** — expense category
- **Amount** — fixed monthly amount
- **Day of Month** — what day the charge hits (1–31)
- **End Date** — (optional) last month it should generate (e.g., 2027-02 for a payment ending in February 2027)
- **Active** — toggle to pause/resume without deleting

On each app open, any active recurring templates that haven't been generated for the current billing month are automatically created as purchases. Editing a template does not re-trigger for the current month. Deleting a generated purchase will not cause it to regenerate.

## Tech Stack

- Vanilla JavaScript (no framework) — `app.js`
- Tailwind CSS (CDN) + custom styles — `styles.css`
- Chart.js (CDN)
- Firebase Auth + Firestore (CDN, compat mode)

## Firestore Structure

```
users/{uid}/
  purchases/     — individual expense records
  categories/    — user's expense categories
  banks/         — bank names + SOA dates
  recurring/     — recurring expense templates
  recurringLog/  — tracks which templates have been generated for which billing month
  bankMonthly/   — per-bank per-month data (SOA amount, paid status), keyed as {bankName}-{year}-{month}
  (document)     — stores settings (budget, feature flags)
```
