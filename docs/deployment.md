# التشغيل المحلي وتجهيز المشروع للنشر

## المتطلبات

- Node.js 20.9 أو أحدث، بحسب متطلبات Next.js 16.
- قاعدة بيانات PostgreSQL (محلية أو سحابية مثل Neon أو Railway أو غيرها).
- مدير الحزم pnpm أو npm.

## التشغيل المحلي

1. انسخ `.env.example` إلى `.env.local` وعدّل القيم التي تستخدمها (بما فيها `DATABASE_URL`).
2. نفّذ `pnpm install` أو `npm install` لتثبيت الاعتماديات.
3. لتجهيز جداول قاعدة البيانات، نفّذ:
   ```bash
   npm run db:init
   ```
4. نفّذ `npm run dev` ثم افتح `http://localhost:3000/ar`.
5. بعد تعديل الموقع، استخدم `npm run lint` و`npm run typecheck`، ثم `npm run build` قبل النشر.

## لوحة الإدارة والتخزين

تفتح لوحة الإدارة من `/admin`. تضيف العناصر وتعدّلها وتحذفها وتبدّل حالتها عبر API داخلي محمي. يتم حفظ المحتوى والفروع والصور وروابط المجتمع والأعضاء بأمان داخل قاعدة بيانات PostgreSQL.

## النشر

رفع المصدر إلى GitHub يحفظ الكود فقط ولا يشغّل الموقع. أنشئ مستودعًا على GitHub وارفع ملفات المشروع من مجلد `web`، مع عدم رفع `.env.local` أو `node_modules/` أو `.next/` أو ملفات السجل.

قبل إطلاق الموقع، اختر استضافة تدعم Next.js Node API routes (مثل Vercel أو Node.js Server). بعد اختيار الاستضافة:

1. أضف متغيرات `.env.example` إلى إعدادات بيئة المعاينة والإنتاج، مع قيم حقيقية وآمنة (مثل `DATABASE_URL` و`ADMIN_PASSWORD` و`ADMIN_SESSION_SECRET`).
2. اضبط `NEXT_PUBLIC_SITE_URL` على النطاق النهائي لاستخدامه في الروابط وبيانات الموقع وخريطة الموقع.
3. انشر معاينة، وراجع صفحات RTL وLTR وتسجيل الدخول وروابط الصفحات على الهاتف، ثم انشر للإنتاج.

## الاسترجاع والتحديث

### النسخ الاحتياطي

أنشئ نسخة مخصصة بصيغة PostgreSQL القابلة للاستعادة، واحتفظ بها في مخزن آمن خارج المستودع:

```powershell
$backupFile = "ict-backup-$(Get-Date -Format yyyyMMdd-HHmmss).dump"
pg_dump --format=custom --no-owner --no-acl --file=$backupFile $env:DATABASE_URL
```

تأكد أن الأمر انتهى برمز نجاح، وأن ملف النسخة موجود وغير فارغ. لا ترفع النسخ أو بيانات الاعتماد إلى GitHub.

### الاستعادة في قاعدة منفصلة

نفّذ الاستعادة أولًا في قاعدة اختبار فارغة. عيّن `ADMIN_DATABASE_URL` لاتصال إداري بقاعدة الاختبار، و`RESTORE_DATABASE_URL` لاتصال قاعدة الاختبار الجديدة، ثم نفّذ:

```powershell
$backupFile = "C:\backups\ict-backup.dump"
createdb --maintenance-db=$env:ADMIN_DATABASE_URL ict_restore_test
pg_restore --exit-on-error --no-owner --no-acl --dbname=$env:RESTORE_DATABASE_URL $backupFile
psql $env:RESTORE_DATABASE_URL --command="SELECT count(*) AS content_records FROM site_content_records;"
psql $env:RESTORE_DATABASE_URL --command="SELECT count(*) AS media_files FROM media_assets;"
```

قارن أعداد السجلات والصور مع القاعدة الأصلية، وافحص عينة من السجلات والصور عبر الموقع قبل اعتماد الاستعادة. لا توجّه `RESTORE_DATABASE_URL` إلى الإنتاج؛ لاختبار استعادة الإنتاج استخدم نسخة قاعدة منفصلة.

### تحديث المخطط

بعد ضبط `DATABASE_URL` على القاعدة المقصودة، شغّل أمر التهيئة، وأعد تشغيله للتأكد من أنه آمن عند التكرار:

```powershell
pnpm db:init
pnpm db:init
```

تحقق من بقاء المحتوى والصور قبل التهيئة وبعدها. راجع صلاحية روابط الموارد والفرص بشكل دوري. لا تضع كلمات المرور أو أسرار الجلسة أو بيانات الاعتماد في GitHub؛ استخدم دائمًا إعدادات البيئة في منصة الاستضافة.

### اختبار واجهات الإدارة

شغّل الموقع على قاعدة بيانات منفصلة اسمها ينتهي بـ `_test` أو `_testing`، ثم عيّن بيانات الدخول الاختبارية في الجلسة الحالية وشغّل:

```powershell
$env:ACCEPTANCE_BASE_URL = "http://localhost:3000"
$env:DATABASE_URL = "postgresql://postgres:postgres@localhost:5432/ict_test"
$env:ADMIN_PASSWORD = "<test-only-password>"
$env:ADMIN_SESSION_SECRET = "<test-only-secret-at-least-32-characters>"
pnpm test:acceptance
```

يفحص السكربت رفض الدخول غير المصرح والجلسة المنتهية، إضافة المحتوى وتعديله وحذفه، بقاء المسودة خاصة وظهور المنشور في البحث، عمليات الحفظ المتزامنة، الفروع وروابط المجتمع، ورفع الصور وعرضها واستبدالها وحدود الحجم والصيغ. ينظّف سجلات الاختبار ويعيد روابط المجتمع الأصلية. يرفض التنفيذ إذا لم ينته اسم قاعدة البيانات بـ `_test` أو `_testing`.
