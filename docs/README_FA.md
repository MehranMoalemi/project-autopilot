# Project Autopilot v3 — راهنمای فارسی npm

این نسخه برای انتشار عمومی آماده‌سازی شده ولی **روی npm منتشر نشده**. نام موقت `project-autopilot-docs-cli` است و قبل از انتشار باید آزاد بودن نام و اطلاعات Publisher بررسی شود.

## ساخت پروژه جدید

ابتدا پکیج (پس از انتشار) را نصب کن:

```bash
mkdir my-new-app && cd my-new-app
npm init -y
npm install -D project-autopilot-docs-cli@latest
npx --no-install autopilot init
npx --no-install autopilot doctor
npx --no-install autopilot prompt
```

بعد Codex/Claude را در ریشه پروژه باز کن و متن `templates/START_PROMPT_FA.md` را به همراه ایده کامل پروژه بده. Master Prompt فقط یک بار آرشیو می‌شود و Living Specification در پروژه باقی می‌ماند.

## نصب روی پروژه قدیمی v2/v2.1/v2.2/v2.3/v2.4

```bash
npm install -D project-autopilot-docs-cli@latest
npx --no-install autopilot update --dry-run
npx --no-install autopilot update
npx --no-install autopilot doctor
npx --no-install autopilot prompt
```

این دستور فقط `AGENTS.md` (با بلوک markerدار جدید)، `.autopilot/POLICY.md`، `.autopilot/config.json` و فایل‌های مدیریت نسخه خودش را ایجاد/آپدیت می‌کند. هیچ Feature ID، Status، گزارش قدیمی، داده اپ، مستندات اصلی یا تغییرات Dirty را بازنویسی نمی‌کند.

**دقت:** فایل اصلی `AGENTS.md` قبل از نصب ممکن است قواعد v2/v2.4 داشته باشد. قواعد جدید برای حذف وسواس روتین اضافه می‌شوند، اما Gateهای واقعی امنیت/Release پابرجا هستند.

## آپدیت تک‌دستوری در آینده

در `package.json` پروژه خودت یک بار این script را قرار بده:

```json
"autopilot:upgrade": "npm install -D project-autopilot-docs-cli@latest && autopilot update"
```

از آن پس:

```bash
npm run autopilot:upgrade
```

نیازی به دریافت ZIP و کپی اسکریپت Migration نیست. **اما Migrationهای Schema واقعاً ناسازگار همچنان باید در نسخه جدید پکیج توسعه و تست شوند.** اگر Schema سفارشی پروژه ناشناخته بود، ابزار به‌صورت امن متوقف می‌شود.

## سایر فرمان‌ها

```bash
npx --no-install autopilot status
npx --no-install autopilot next
npx --no-install autopilot recommend --task-id F-043
npx --no-install autopilot milestone --milestone rc-1
npx --no-install autopilot milestone --milestone rc-1 --apply
npx --no-install autopilot report
npx --no-install autopilot rollback --dry-run
```

در چت ایجنت `continue` و `ادامه بده` هر دو معادل‌اند. `visual report` فرمان مستقل ساخت سایت گزارش HTML و Design System است. این کار فقط با دستور صریح اجرا می‌شود و برای توسعه عادی هزینه توکن اضافی ایجاد نمی‌کند.

## آزمون پکیج قبل از انتشار

فایل `.tgz` داخل خروجی تحویل برای تست نصب محلی در اختیار است:

```bash
npm install -D ./project-autopilot-docs-cli-3.0.0-beta.1.tgz
npx --no-install autopilot update --dry-run
```

برای پروژه جدید `init` و برای پروژه موجود `update` بزن. برای انتشار عمومی ابتدا [PUBLISHING.md](PUBLISHING.md) را بخوان.
