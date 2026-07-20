# خارطة انتقال createCV إلى أساس SaaS

> خارطة تخطيط فقط. لا تنفذ حسابات أو قاعدة بيانات أو migrations أو اشتراكات. كل مرحلة مشروطة ببوابات القرار والمراجعة الأمنية.

## 1. الانتقال الآمن من Anonymous إلى Account

### مبادئ الانتقال

- يبقى البدء المجهول متاحًا وفق قرار المنتج، وحالته memory-only كما هي حتى يوافق المستخدم صراحة على الحفظ.
- `createcv_anon` يبقى معرف حصة فقط ولا يصبح session ولا owner ولا دليلًا على ملكية بيانات DOM.
- تسجيل الدخول لا يحفظ السيرة الموجودة تلقائيًا؛ نجاح المصادقة وقرار حفظ السيرة حدثان منفصلان.
- كل transfer يأخذ snapshot محليًا بعد تحقق `ResumeSchema`، ويعرض ملخصًا واسم الحساب والوجهة قبل الإرسال.
- الخادم ينشئ resume جديدًا تحت `auth.userId` باستخدام idempotency key؛ لا يقبل owner ID من العميل.

### رحلة مستخدم بدأ مجهولًا

1. يبني السيرة في الذاكرة ويتلقى التنبيه الحالي بعدم الحفظ.
2. يختار “حفظ في حساب”؛ لا يُرسل CV بعد.
3. إذا لم يكن مصادقًا، يبدأ تسجيل/دخول مع حفظ snapshot مؤقت داخل closure/ذاكرة الصفحة فقط ما أمكن، لا `localStorage` دائم.
4. بعد نجاح المصادقة يعرض النظام شاشة موافقة: الحساب المقصود، عنوان السيرة، وما سيُحفظ.
5. يؤكد المستخدم؛ يرسل snapshot مع idempotency key وbase schema version.
6. يعيد الخادم resume ID/version ID مملوكين، ثم يمسح snapshot الانتقالي من الذاكرة ويحدّث UI إلى saved state.
7. عند الفشل تبقى السيرة المحلية دون ادعاء نجاح، ويمكن retry بنفس المفتاح.

### الأجهزة العامة والحساب المختلف

- إذا كانت الصفحة تحتوي سيرة قبل login، يظهر تحذير صريح بأنها قد تكون لشخص آخر على الجهاز.
- لا transfer تلقائي عند تبديل الحساب أو استعادة session من cookie.
- recent authentication مطلوب قبل تأكيد transfer على جهاز مشترك وفق risk policy.
- يظهر البريد المقنع/اسم الحساب في confirmation ويتيح “عدم الحفظ ومسح السيرة من هذا الجهاز”.
- logout لا ينسب DOM الحالي للمستخدم التالي؛ يجب reset أو prompt واضح وفق قرار privacy.

### shared-link read-only وMake an editable copy

- فتح `?cv=` يبقى read-only ولا يرتبط بالحساب حتى لو كان المشاهد logged in.
- “Make an editable copy” يفصل URL أولًا ويحوّل البيانات إلى draft محلي مجهول فقط.
- الحفظ بعد ذلك يحتاج action ثانٍ وموافقة صريحة باسم “حفظ هذه النسخة في حسابي”.
- لا يُنقل source owner أو أي ادعاء ملكية من الرابط؛ النسخة الجديدة تحصل على ID وversion مستقلين.
- إن تطابق `content_hash` مع سيرة موجودة، يعرض النظام خيار فتح القائمة أو إنشاء نسخة؛ لا يدمج تلقائيًا.

### الحالات المنقطعة

- signup منقطع: تبقى السيرة في الصفحة الحالية فقط؛ refresh يتبع سياسة memory-only الحالية ويفقدها مع تحذير مسبق.
- session منتهية أثناء الحفظ: يعاد `AUTH_REQUIRED`، ثم يعاد التحقق دون إرسال duplicate بفضل idempotency.
- tabان يحفظان snapshot نفسه: idempotency يمنع نسختين غير مقصودتين، بينما “Duplicate intentionally” يولد مفتاحًا جديدًا.
- إذا تغيرت السيرة أثناء auth، تظهر مقارنة revision ويطلب تأكيد snapshot الأحدث؛ لا يحفظ captured stale state صامتًا.
- بعد نجاح الحفظ فقط تُمسح الحالة الانتقالية؛ لا يمسح التطبيق DOM قبل receipt موثق.

### الموافقة والخصوصية

- نص الموافقة يوضح أن البيانات ستنتقل من ذاكرة المتصفح إلى تخزين حساب دائم، وسياسة الاحتفاظ والحذف.
- لا يخلط consent للخدمة مع consent للـAI أو التسويق.
- يجب توفير “استمر دون حساب” و“امسح الآن” إذا سمح نموذج المنتج.
- shared computers تحتاج logout-all/clear local UI، منع cache للردود الخاصة، وعدم وضع resume IDs أو content في URL تحليلي.

## 2. مراحل التنفيذ

### المرحلة 1 — إعداد configuration والأسرار

- الهدف: تعريف عقود config وfeature flags وأسماء الأسرار دون قيم ودون اتصال خارجي.
- المتطلبات: اعتماد فئة auth/DB وبيئات dev/staging/production.
- المناطق المتوقعة: config validation، وثائق env، secret inventory وADR.
- المخاطر: default غير آمن، خلط أسرار البيئات، تسرب logs.
- الاختبارات: fail-fast، redaction، عدم طباعة القيم، production-required flags.
- التحقق اليدوي: مراجعة أسماء variables وصلاحيات secrets manager.
- rollback: إزالة flags غير المستخدمة؛ لا بيانات أو migration.
- الاكتمال: config contract معتمد ولا secret في Git.

### المرحلة 2 — أساس اتصال قاعدة البيانات

- الهدف: adapter اتصال وhealth/close فقط خلف flag، بلا بيانات مستخدم.
- المتطلبات: اختيار فئة/مزود DB ومنطقة وTLS وpool limits.
- المناطق: `server/lib` adapter، config، readiness، tests.
- المخاطر: exhaustion، اتصال بلا TLS، health يكشف تفاصيل.
- الاختبارات: config، timeout، unavailable fail-safe، graceful close، redacted errors.
- اليدوي: staging connectivity وrotation لسر اختبار.
- rollback: تعطيل flag وإزالة الخدمة من readiness إن لم تستخدم.
- الاكتمال: اتصال staging مستقر ولا query منتج.

### المرحلة 3 — migrations أولية بعد الموافقة فقط

- الهدف: إنشاء أقل جداول identity/session الأساسية المعتمدة.
- المتطلبات: اعتماد schema وbackup/restore وmigration tool.
- المناطق: migration directory مستقبلية وأداة تشغيل مستقلة.
- المخاطر: lock، drift، rollback مدمّر.
- الاختبارات: up على DB فارغة، idempotent deployment، constraints، restore fixture.
- اليدوي: dry run staging وقياس lock/مدة.
- rollback: rollback تطبيقي/forward fix؛ backup قبل destructive.
- الاكتمال: checksum ومراجعة وموافقة تشغيلية؛ لا migration تلقائية مبهمة عند boot.

### المرحلة 4 — backend المصادقة

- الهدف: provider adapter أو self-hosted service، session issuance، middleware principal.
- المتطلبات: المرحلتان 1–3 وقرار auth.
- المناطق: auth service/routes/session store/CSRF/limits/errors.
- المخاطر: fixation، enumeration، token leakage، OAuth confusion.
- الاختبارات: login/register contracts، rotation/revocation، CSRF، brute force، logs.
- اليدوي: staging flows بحسابات اختبار.
- rollback: إيقاف التسجيل، إبطال جلسات التجربة، إبقاء anonymous.
- الاكتمال: threat-model acceptance ولا token في localStorage.

### المرحلة 5 — واجهة التسجيل والدخول

- الهدف: UI ثنائية اللغة تصل إلى backend دون التعامل مع أسرار.
- المتطلبات: auth backend مستقر وعقود errors.
- المناطق: HTML/CSS/i18n/client auth module.
- المخاطر: phishing-like UI، كشف الحساب، ضعف focus/RTL.
- الاختبارات: unit وE2E/a11y وRTL/mobile وerrors/retry.
- اليدوي: keyboard وNVDA/VoiceOver والأجهزة المستهدفة.
- rollback: feature flag يخفي UI ويبقي anonymous.
- الاكتمال: لا حفظ CV تلقائي ولا تغيير للمحرر.

### المرحلة 6 — تحقق البريد واستعادة كلمة المرور

- الهدف: verify/resend/forgot/reset كاملة وآمنة.
- المتطلبات: مزود بريد معتمد وtemplates وسياسة token.
- المناطق: token service، email adapter، routes، UI.
- المخاطر: enumeration، token replay، link leakage، email bombing.
- الاختبارات: expiry/one-time/hash، uniform responses، limits، session revocation.
- اليدوي: staging mailbox وروابط منتهية/مستخدمة.
- rollback: تعطيل الإصدار الجديد مع إبقاء login للحسابات المتحققة؛ runbook دعم.
- الاكتمال: لا token plaintext في DB/logs.

### المرحلة 7 — إدارة الجلسات

- الهدف: list/revoke one/logout-all وidle/absolute expiry.
- المتطلبات: session model وrecent-auth policy.
- المناطق: session APIs وصفحة الأجهزة.
- المخاطر: IDOR، إبطال الجلسة الخطأ، metadata مفرطة.
- الاختبارات: cross-user، rotation races، expiry، password-change revocation.
- اليدوي: جهازان/متصفحان وlogout-all.
- rollback: تعطيل list UI مع إبقاء server logout/revocation.
- الاكتمال: ownership وإبطال ذري ومراقب.

### المرحلة 8 — middleware الملكية

- الهدف: primitives موحدة لـuser-owned resources قبل أول مورد فعلي.
- المتطلبات: principal موثوق ونمط repository.
- المناطق: authorization policies وquery helpers.
- المخاطر: IDOR وmass assignment وadmin bypass.
- الاختبارات: user A/B، anonymous، deleted user، admin explicit policies.
- اليدوي: مراجعة deny-by-default وقائمة routes.
- rollback: لا توصيل موارد حتى القبول؛ إزالة helper بلا بيانات.
- الاكتمال: لا route يعتمد UI أو client owner ID.

### المرحلة 9 — السير المحفوظة

- الهدف: create/list/read/update/delete لسيرة مملوكة، مع transfer صريح.
- المتطلبات: ownership، schema، consent UX، idempotency.
- المناطق: resume repository/service/routes وclient save UI.
- المخاطر: cross-user access، overwrite، حفظ shared data بلا consent.
- الاختبارات: IDOR، strict schema، idempotency، cache headers، transfer states.
- اليدوي: anonymous→account وجهاز مشترك/shared copy.
- rollback: read-only للمحفوظ وتعطيل create/update؛ عدم حذف البيانات.
- الاكتمال: owner-scoped queries وreceipt واضح.

### المرحلة 10 — versions وautosave

- الهدف: immutable versions وoptimistic concurrency وautosave قابل للاسترداد.
- المتطلبات: saved resumes مستقرة وسياسة retention/conflicts.
- المناطق: version service، revision/ETag contract، autosave coordinator.
- المخاطر: data loss، version storm، stale overwrite، تكلفة تخزين.
- الاختبارات: conflicting tabs، retries، dedup hash، restore، retention.
- اليدوي: offline/online وrefresh وإغلاق أثناء save.
- rollback: تعطيل autosave والعودة للحفظ اليدوي؛ إبقاء النسخ.
- الاكتمال: لا silent overwrite ومؤشر حالة صادق.

### المرحلة 11 — إعدادات الحساب

- الهدف: profile وتغيير البريد/كلمة المرور واللغة.
- المتطلبات: recent-auth وverify flows.
- المناطق: account APIs/UI/i18n.
- المخاطر: takeover عبر تغيير البريد، mass assignment.
- الاختبارات: allowlist، reauth، notifications، CSRF، a11y.
- اليدوي: EN/AR وdevice sessions بعد التغيير.
- rollback: جعل الإعدادات read-only مع runbook دعم.
- الاكتمال: تغييرات حساسة موثقة بلا PII في logs.

### المرحلة 12 — تصدير البيانات

- الهدف: export كامل قابل للنقل لكل موارد المالك.
- المتطلبات: inventory بيانات وformat/expiry policy.
- المناطق: export job، private artifact، status/download UI.
- المخاطر: تسريب مستخدم آخر، رابط طويل، incomplete snapshot.
- الاختبارات: ownership، consistency، expiry، encryption/access، large account.
- اليدوي: فتح الملف والتحقق من العربية والعلاقات.
- rollback: إيقاف jobs جديدة مع إكمال/حذف القائمة.
- الاكتمال: export موثق وشامل ومؤقت.

### المرحلة 13 — حذف الحساب

- الهدف: workflow idempotent مع grace إن اعتمد وحذف دائم.
- المتطلبات: retention/legal map وsubscription/file workflows.
- المناطق: deletion orchestrator، jobs، UI/status.
- المخاطر: حذف ناقص أو خاطئ، orphan files، retained sessions.
- الاختبارات: retry، partial failure، cancel grace، permanent purge، legal exceptions.
- اليدوي: staging account كامل ثم proof of deletion.
- rollback: إيقاف بدء حذف جديد؛ لا “استعادة” بعد purge.
- الاكتمال: sessions revoked وكل owner path مغطى.

### المرحلة 14 — استخدام AI خاص بالمستخدم

- الهدف: accounting دائم وربط limits بالخطة دون إضعاف الحماية المجهولة.
- المتطلبات: user/session/subscription decisions وAI tables.
- المناطق: AI guard/accounting repository/usage UI.
- المخاطر: double charge، bypass بتبديل الهوية، PII logs.
- الاختبارات: anonymous/user transition، success/reject/refund، idempotency، concurrency.
- اليدوي: staging mocked provider أولًا ثم smoke غير حساس بموافقة منفصلة.
- rollback: الرجوع لحصص anonymous المحافظة؛ reconcile accounting.
- الاكتمال: لا content في usage logs وحصة ذرية.

### المرحلة 15 — أساس الاشتراكات

- الهدف: plans/subscriptions/entitlements provider-neutral بلا بيع حتى اعتماد الدفع.
- المتطلبات: نموذج تجاري وقانوني وVAT وprovider decision.
- المناطق: catalog/entitlement service والجداول المعتمدة.
- المخاطر: entitlement drift، race عند renewal، صلاحية من UI فقط.
- الاختبارات: state transitions، trial/grace/cancel، plan versions.
- اليدوي: سيناريوهات زمنية staging.
- rollback: plans hidden وfree entitlements ثابتة.
- الاكتمال: server-side entitlement ومخطط provider-neutral.

### المرحلة 16 — أساس تخزين الملفات

- الهدف: upload quarantine/scan/signed access metadata.
- المتطلبات: provider/region/types/limits/retention approval.
- المناطق: storage adapter، file service، scan callbacks.
- المخاطر: malware، MIME spoof، IDOR، orphan objects، cost abuse.
- الاختبارات: ownership، size/type، failed scan، signed expiry، deletion.
- اليدوي: staging clean/malicious fixtures المعتمدة.
- rollback: تعطيل upload، إبقاء delete/download الآمن للموجود.
- الاكتمال: لا public bucket ولا raw key trust.

### المرحلة 17 — أساس الإدارة

- الهدف: أقل عمليات تشغيل لازمة مع audit، لا لوحة شاملة.
- المتطلبات: admin policy وstep-up وsupport runbooks.
- المناطق: policy/service/audit وربما UI منفصلة.
- المخاطر: privilege escalation، insider access، PII exposure.
- الاختبارات: role grants، deny user، step-up، immutable audit.
- اليدوي: least-privilege review وbreak-glass drill.
- rollback: إبطال admin sessions وتعطيل endpoints.
- الاكتمال: لا self-promotion ولا CV access افتراضي.

### المرحلة 18 — مراقبة الإنتاج

- الهدف: metrics/traces/alerts آمنة وSLOs دون محتوى.
- المتطلبات: monitoring vendor decision وdata classification.
- المناطق: telemetry adapters، dashboards، alerts، runbooks.
- المخاطر: PII telemetry، alert fatigue، cardinality/cost.
- الاختبارات: redaction، sampling، failure isolation، synthetic health.
- اليدوي: incident drill وalert routing.
- rollback: تعطيل exporter لا ضوابط التطبيق.
- الاكتمال: auth/DB/AI/payment signals وon-call ownership.

### المرحلة 19 — المراجعة الأمنية

- الهدف: threat model محدث واختبار authorization/session/CSRF/OAuth/deletion.
- المتطلبات: اكتمال المرشحة للإطلاق وبيئة staging مماثلة.
- المناطق: الاختبارات والتكوين والrunbooks، وإصلاحات صغيرة منفصلة.
- المخاطر: قبول استثناءات بلا مالك أو مدة.
- الاختبارات: SAST/SCA، IDOR matrix، abuse/load، restore، secrets scan.
- اليدوي: penetration test مستقل عند مستوى المخاطر المناسب.
- rollback: منع الإطلاق وتعطيل القدرات عالية الخطر.
- الاكتمال: لا critical/high مفتوح بلا قبول موثق وخطة.

### المرحلة 20 — جاهزية الإطلاق

- الهدف: قرار go/no-go مبني على أدلة.
- المتطلبات: security، legal، support، monitoring، backups، rollback.
- المناطق: release checklist وrunbooks وfeature flags.
- المخاطر: config drift، migration failure، support gaps.
- الاختبارات: full non-browser + E2E/a11y + migration/restore + smoke staging.
- اليدوي: RTL/mobile/email/OAuth/payment/file scenarios المعتمدة.
- rollback: release rollback وDB forward strategy وتعطيل flags.
- الاكتمال: موافقات المالكين، SLO/on-call، backups/restores، privacy docs محدثة.

## 3. أول Sprint تنفيذي مقترح بعد الموافقة

لا تُنفذ هذه المهام ضمن هذه الوثيقة:

1. **المهمة الأولى المقترحة:** إضافة عقود configuration وfeature flags غير مفعلة للمصادقة وقاعدة البيانات، مع اختبارات fail-fast وredaction فقط؛ بلا اتصال DB أو dependency أو route. هذه قابلة للتراجع ولا تهاجر بيانات.
2. اعتماد ADR مستقل يثبت فئة auth وDB ومنطقة البيانات ومصدر session truth، دون تثبيت مكتبات بعد.
3. بناء DB connection adapter وhealth/close خلف flag في staging، بلا migrations أو queries منتج.
4. إنشاء migration أولية منفصلة لجداول `users/auth_identities/user_sessions` بعد مراجعة واعتماد صريح وbackup plan.
5. تنفيذ session middleware واختبار rotation/revocation/CSRF في backend فقط قبل أي UI أو resume storage.

لا تجمع المهام auth وDB وUI وmigration في PR واحد.

## 4. بوابات القرار

- [ ] فئة المصادقة والتوصية/fallback النهائيان.
- [ ] فئة قاعدة البيانات، المنطقة، replication وRPO/RTO.
- [ ] مزود البريد، sender domain، bounce/abuse handling.
- [ ] هل Google login مطلوب، وسياسة linking/duplicate email.
- [ ] idle وabsolute session duration وrecent-auth window وMFA roadmap.
- [ ] data retention لكل users/resumes/versions/logs/exports/backups.
- [ ] autosave cadence، conflict policy، offline behavior.
- [ ] عدد السير المجانية وعدد/عمر versions.
- [ ] AI limits لكل anonymous/free/paid وسياسة refund للفشل.
- [ ] account deletion grace period والاستثناءات القانونية.
- [ ] صيغة data export ومدة رابط التنزيل.
- [ ] نموذج الاشتراك/trial/grace/cancel/refund والأسعار والVAT.
- [ ] file purposes/types/sizes/scan/retention والمنطقة.
- [ ] admin access policy وstep-up وbreak-glass ومراجعة الصلاحيات.
- [ ] monitoring/SLO/on-call/incident notification policy.

أي بوابة تؤثر في schema أو الأمن توقف المرحلة التابعة حتى اعتمادها كتابةً.

## 5. Definition of Done لكل مهمة SaaS مستقبلية

### المراجعة والكود

- نطاق صغير ومراجعة مستقلة، بلا refactor غير مرتبط.
- عقود API/schema/versioning موثقة، وfeature flag عند rollout تدريجي.
- لا TODO أمني غامض ولا capability مخفية فقط في UI.

### الاختبارات

- unit/integration/security واختبارات فشل وتزامن/idempotency.
- cross-user/role matrix لكل مورد مملوك.
- E2E للرحلة المعنية في متصفحات الدعم عندما تتوفر البيئة.
- coverage للمسار العربي والإنجليزي والحالات المنتهية/المكررة.

### الأمن والخصوصية

- threat model محدث، CSRF/IDOR/session/abuse checks بحسب المسار.
- لا أسرار أو tokens أو CV/JD/prompts/provider output في logs.
- data minimization وretention/deletion/export مغطاة.
- SCA/secrets scan ومراجعة dependency قبل الإضافة.

### إمكانية الوصول وRTL/mobile

- keyboard/focus/names/errors/live regions وفق الحاجة وWCAG target المعتمد.
- مراجعة عربية بشرية، RTL ومحتوى مختلط.
- widths المحمولة وأهداف لمس وحالات loading/retry/offline.

### التشغيل

- metrics/alerts بلا PII، request correlation، runbook ومالك تنبيه.
- migration forward-compatible وbackup/restore evidence عند وجود DB change.
- rollback مجرب أو موثق بحدود واضحة، ولا يعتمد على حذف بيانات عشوائي.
- config/env/docs/privacy/terms محدثة قبل الإطلاق.
- `npm run check` وE2E المعنية وmanual acceptance ناجحة، مع عدم ادعاء اختبار لم يُجر.

لا تعتبر أي مرحلة مكتملة بمجرد نجاح happy path؛ يلزم إثبات رفض الوصول غير المملوك وفشل آمن واستعادة تشغيلية.
