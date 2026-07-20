# مقترح معمارية المصادقة والحسابات في createCV

> هذه وثيقة تصميم غير تنفيذية. التوصية والفallback مقترحان يحتاجان موافقة مالك المنتج والتحقق الحالي من المتطلبات القانونية والتشغيلية وتوفر الخدمات.

## 1. قدرات الحساب المطلوبة

### التسجيل

1. يرسل المستخدم بريدًا وكلمة مرور وموافقات مطلوبة.
2. يتحقق الخادم من الشكل والطول والسياسة ويطبق limits مضادة للتعداد والإساءة.
3. ينشأ حساب بحالة `pending_verification` وهوية password، دون منح قدرات حساسة قبل التحقق وفق قرار المنتج.
4. ترسل رسالة تحقق عبر مزود بريد يُختار لاحقًا؛ الرد العام لا يكشف وجود البريد.
5. بعد التحقق تنشأ جلسة جديدة أو يطلب login بحسب السياسة المعتمدة.

### الدخول والخروج

- login يقبل credentials عبر HTTPS فقط، ويصدر session ID عشوائيًا داخل cookie مستقلة عن `createcv_anon`.
- نجاح login يدوّر الجلسة لمنع fixation ويسجل metadata جهاز محدودة.
- logout يبطل سجل الجلسة server-side ثم يمسح cookie حتى إن تعذر الإبطال؛ يجب أن يكون idempotent.
- لا تُعاد كلمات المرور أو hashes أو provider tokens إلى العميل.

### التحقق والاستعادة

- طلب إعادة إرسال التحقق وforgot-password يعيدان ردًا عامًا موحدًا.
- token التحقق/reset عشوائي عالي entropy، مخزن hash فقط، قصير العمر وأحادي الاستخدام.
- password reset يبطل token، يدوّر security version، ويبطل الجلسات وفق قرار واضح؛ الافتراضي المقترح إبطال الجميع.
- تغيير البريد يحتاج إثبات البريد الجديد، وإشعار القديم، وإعادة مصادقة حديثة.

### Google login عند ملاءمته

- قدرة اختيارية لا تُنفذ قبل اعتماد Google وسياسة account linking.
- يبدأ التدفق من الخادم مع state وPKCE، وnonce عند OpenID Connect.
- callback يتحقق من issuer/audience/nonce/redirect URI والبريد الموثق حسب سياسة الثقة.
- لا يُدمج حسابان بالبريد وحده دون تدفق linking صريح وإثبات الجانبين.

### إدارة الجلسات والأجهزة

- صفحة إعدادات تعرض الجلسات النشطة: وقت الإنشاء، آخر استخدام تقريبي، جهاز/متصفح مختصر، وIP تقريبي عند الحاجة الأمنية.
- يمكن إبطال جلسة واحدة أو جميع الجلسات الأخرى، مع منع IDOR عبر user ownership.
- تغيير كلمة المرور، حذف الحساب، أو حدث أمني يمكنه إبطال جميع الجلسات.

### إعدادات الحساب

- عرض وتعديل الاسم المفضل واللغة والمنطقة الزمنية عند اعتماد الحقول.
- تغيير البريد وكلمة المرور يتطلبان recent authentication.
- تنزيل export وحذف الحساب عمليتان عاليتا الحساسية مع step-up وconfirmation واضح.
- الحذف يمر بحالة workflow قابلة للاستئناف ويغطي السير والإصدارات والملفات والاشتراك ضمن سياسة الاحتفاظ.

### الأدوار

- `anonymous`: لا حساب ولا ملكية server-side؛ يستعمل المنتج المؤقت والحصص المجهولة.
- `user`: يدير موارده المملوكة فقط.
- `admin`: عمليات تشغيل محددة، لا وصول افتراضي لمحتوى السيرة، ويحتاج منحًا خارج self-service وstep-up.

## 2. خيارات المعمارية

| المعيار | Option A — خدمة مصادقة مُدارة | Option B — مصادقة self-hosted في Express | Option C — مصادقة ضمن منصة backend/database |
|---|---|---|---|
| توافق Vanilla JS وExpress | جيد عبر redirect/SDK محدود أو server broker | مباشر لكن يحتاج بناء كل التدفقات | جيد إذا قبل المشروع نمط المنصة وSDK |
| المسؤولية الأمنية | المزود يتحمل جزءًا كبيرًا؛ التطبيق يبقى مسؤولًا عن الجلسة والتفويض | مسؤولية createCV كاملة | مشتركة مع المنصة وتكوين سياساتها |
| زمن التطوير | الأقل غالبًا | الأعلى | متوسط غالبًا |
| تحقق البريد/reset | عادة قدرة مدمجة؛ يجب التحقق حاليًا | يجب بناؤهما وتشغيل البريد | غالبًا مدمجان؛ يلزم تحقق حالي |
| Google OAuth | عادة مدعوم؛ يلزم تحقق حالي | بناء وتدقيق التكامل داخليًا | غالبًا مدعوم؛ يلزم تحقق حالي |
| إدارة الجلسات | تختلف؛ قد تحتاج سجل جلسة تطبيقيًا | تحكم كامل | مرتبطة بنموذج المنصة |
| vendor lock-in | متوسط إلى مرتفع بحسب العقود والهويات | منخفض تقنيًا، مرتفع تشغيليًا على الفريق | مرتفع نسبيًا للهوية والبيانات |
| التكلفة التشغيلية | غير قابلة للتقدير دون عروض حالية | تشغيل وأمن وبريد ومراقبة على المشروع | غير قابلة للتقدير دون عروض حالية |
| صعوبة الهجرة | تحتاج export وربط subject IDs | schema تحت السيطرة لكن الهجرة الأمنية معقدة | قد تكون عالية بسبب تكامل auth/DB |
| إقامة البيانات والخصوصية | تعتمد المنطقة والعقد وDPA؛ تحقق خارجي مطلوب | يحددها اختيار الاستضافة والبريد | تعتمد مناطق المنصة وعقودها |
| الملاءمة لسوق سعودي | ممكنة فقط بعد تحقق قانوني وإقامة/نقل البيانات | مرنة لكن عبء الأمان كبير | ممكنة بعد تحقق قانوني وتقني |
| تعقيد الاختبار | عقود المزود + callbacks + التطبيق | كل التدفقات والأمن داخليًا | عقود وسياسات المنصة + التطبيق |

لا يثبت المستودع أسعارًا أو SLA أو مناطق استضافة أو امتثال أي مزود؛ كل ذلك يحتاج تحققًا خارجيًا حديثًا قبل القرار.

## 3. المعمارية المقترحة

### التوصية المقترحة — Option A

استخدام فئة managed authentication، مع Express كـbackend-for-frontend ينهي callback وينشئ جلسة تطبيق server-side. لا يضع العميل access token طويل العمر في `localStorage`، ولا يعتمد على SDK واجهة كحد تفويض.

الأسباب:

- يقلل بناء وتدقيق hashing والتحقق والاستعادة وOAuth من الصفر.
- يلائم Express الحالي دون تحويل الواجهة إلى framework آخر.
- يحافظ على authorization وownership داخل الخادم وقاعدة بيانات المنتج.
- يسمح بفصل provider identity عن user ID الداخلي لتسهيل الهجرة.

المخاطر التي يخفضها: أخطاء تخزين كلمات المرور، reset tokens، OAuth protocol، وبعض عمليات مكافحة الإساءة. ولا يلغي IDOR أو CSRF أو session theft أو سوء ربط الحسابات؛ تبقى مسؤولية التطبيق.

اعتماد المقترح يحتاج لاحقًا dependencies رسمية محدودة للتحقق من tokens/OIDC أو SDK server، وعميل بريد إن لم يكن ضمن الخدمة. لا تُضاف أي dependency قبل اختيار المزود ومراجعة package/security posture.

أسماء متغيرات محتملة فقط:

- `AUTH_ISSUER_URL`
- `AUTH_CLIENT_ID`
- `AUTH_CLIENT_SECRET`
- `AUTH_CALLBACK_URL`
- `AUTH_COOKIE_NAME`
- `AUTH_SESSION_SECRET` أو مفتاح توقيع/تشفير إذا احتاج التصميم
- `AUTH_IDLE_TIMEOUT_SECONDS`
- `AUTH_ABSOLUTE_TIMEOUT_SECONDS`
- `EMAIL_FROM_ADDRESS`
- متغيرات مزود البريد التي تحدد بعد اختياره

الخدمات المطلوبة لاحقًا: خدمة هوية مُدارة مع بيئة staging، بريد transactional، مخزن جلسات مشترك، قاعدة بيانات المنتج، secrets manager، monitoring وتنبيهات.

### fallback — Option B

مصادقة self-hosted في Express تصلح إذا فرضت إقامة البيانات أو التكلفة أو متطلبات التحكم عدم استخدام managed service. يجب حينها اعتماد مكتبة ناضجة بدل كتابة primitives، وتخصيص مراجعة أمنية وعمليات بريد ومراقبة واستجابة حوادث. هذا البديل يحتاج وقتًا واختبارات أكثر ولا يُعتمد تلقائيًا.

## 4. نموذج الجلسة

- cookie باسم جديد مثل `createcv_session`؛ لا يعاد استخدام `createcv_anon`.
- `HttpOnly`, `Secure` في الإنتاج، `Path=/`، وبدون domain واسع إلا لسبب موثق.
- `SameSite=Lax` مقترح لتدفقات OAuth top-level؛ إن أمكن `Strict` لتدفقات password فقط. القرار النهائي مرتبط بالتدفقات.
- cookie تحمل session ID opaque عشوائيًا فقط، لا بيانات مستخدم أو صلاحيات قابلة للتعديل.
- يخزن الخادم hash أو معرفًا آمنًا للجلسة، `user_id`, created/last_seen/expires/revoked، وmetadata محدودة.
- rotation عند login، elevation، تغيير credential، وربما دوريًا مع نافذة تداخل قصيرة تمنع race.
- idle timeout وabsolute timeout منفصلان؛ القيم قرار مالك وأمن.
- multi-device جلسات مستقلة، مع revocation فردي وlogout-all.
- تغيير كلمة المرور أو recovery يرفع `session_version` أو يبطل الجلسات ذريًا.
- مخزن DB يسهّل audit وdevice list والإبطال الدائم. Redis يمكن أن يكون cache/accelerator، لكن لا ينبغي أن يكون المصدر الوحيد إن كانت قائمة الأجهزة والتدقيق مطلوبة.
- كل mutation يعتمد cookie يحتاج CSRF token أو نمط double-submit/Origin مضبوطًا وفق المعمارية، مع التحقق من Origin/Referer وJSON content type.
- لا توضع session IDs في URL أو logs أو analytics.

## 5. أمن كلمات المرور

- حد أدنى للطول يقرره المالك وفق إرشاد حديث، مع السماح بعبارات مرور طويلة وعدم فرض قواعد تركيب تضعف الاختيار.
- hashing بخوارزمية مخصصة لكلمات المرور ذات salt ومعاملات memory/time قابلة للترقية. الاختيار النهائي يجب أن يراعي دعم Node والإنتاج وقدرة الأجهزة وDoS؛ لا يُثبت هنا اسم واحد.
- تخزين `hash_algorithm/version/parameters` أو envelope يسمح بإعادة hash عند login.
- فحص breached passwords محليًا أو بخدمة k-anonymity عند اعتماده، دون إرسال كلمة المرور كاملة.
- limits متعددة الأبعاد: IP، معرف حساب مشتق، device risk؛ مع progressive delays وتنبيه، لا lockout دائم سهل الإساءة.
- رسائل login/reset/registration لا تكشف هل الحساب موجود.
- reset/verification tokens عشوائية، hash في DB، expiry قصير، one-time، purpose-bound، وتُلغى عند إصدار/استخدام بديل حسب السياسة.
- لا تُسجل كلمات المرور أو hashes أو tokens أو Authorization headers أو bodies الحساسة.

## 6. أمان OAuth

- `state` عشوائي مربوط بالجلسة المؤقتة ومرة واحدة لمنع login CSRF.
- PKCE مع verifier لا يغادر سياق الخادم/العميل المعتمد حسب التدفق.
- `nonce` عند OIDC والتحقق منه مع issuer وaudience ووقت token والتوقيع.
- redirect URI allowlist ثابتة لكل بيئة؛ لا redirect ديناميكي من query غير موثوق.
- ربط Google بحساب password يتطلب recent authentication للحساب الحالي وإثبات هوية Google.
- duplicate email لا يدمج تلقائيًا؛ تستخدم `auth_identities(provider, provider_subject)` كمفتاح هوية.
- الثقة في `email_verified` تعتمد claim موثقًا وسياسة المزود، ولا تعني تلقائيًا ملكية حساب موجود.
- provider access/refresh tokens لا تُخزن إلا عند حاجة منتج مثبتة؛ إن لزم تُشفر وتُحصر الصلاحيات وتدعم revocation.
- unlink لا يترك الحساب بلا طريقة دخول مؤكدة.

## 7. نموذج التفويض

| الدور | القدرات الأساسية |
|---|---|
| Anonymous | محرر مؤقت، مشاركة URL الحالية، AI بحصة مجهولة؛ لا موارد مخزنة |
| Authenticated user | CRUD لموارده فقط، sessions، export/delete، وقدرات الخطة |
| Administrator | عمليات تشغيل محددة ومراجعة، دون تفويض شامل تلقائي لمحتوى المستخدم |

قواعد التنفيذ:

- middleware يبني `req.auth = { userId, sessionId, roles }` من جلسة موثقة فقط.
- route يستخرج `userId` من principal لا من body/query.
- query المستخدم تكون مثل `WHERE id = :resourceId AND owner_user_id = :authenticatedUserId` أو policy مكافئة.
- الموارد التابعة تُوصل ملكيتها عبر FK إلى مورد مملوك، مع منع تبديل owner عبر mass assignment.
- admin policy منفصلة وقابلة للتدقيق مع step-up. إخفاء زر في UI ليس تفويضًا.
- أخطاء cross-user تعاد 404 أو 403 وفق سياسة تمنع enumeration، وبعقد ثابت.

## 8. مقترح عقود API

العقود التالية مقترحة وليست routes منفذة:

| Method/Path | المصادقة | الإدخال المختصر | الخرج | التحقق والأخطاء الرئيسية | فئة limit |
|---|---|---|---|---|---|
| `POST /api/auth/register` | Anonymous | email,password,locale,consents | accepted + verificationRequired | `INVALID_INPUT`, `REGISTRATION_ACCEPTED`; رد غير معدِّد | auth-write/IP+identity |
| `POST /api/auth/login` | Anonymous | email,password,csrf bootstrap | user summary + session metadata | `INVALID_CREDENTIALS`, `EMAIL_NOT_VERIFIED`, `RATE_LIMITED` | login strict |
| `POST /api/auth/logout` | User | CSRF | 204 | idempotent؛ `UNAUTHENTICATED` حسب السياسة | auth-user |
| `POST /api/auth/logout-all` | User + recent auth | CSRF | revokedCount | `RECENT_AUTH_REQUIRED` | sensitive |
| `GET /api/auth/sessions` | User | — | sessions بلا tokens/IP كامل | ownership | auth-read |
| `DELETE /api/auth/sessions/:id` | User | CSRF | 204 | owner scoped؛ `NOT_FOUND` | sensitive |
| `POST /api/auth/verify-email` | Anonymous | token | verified | token hash/expiry/use؛ `TOKEN_INVALID_OR_EXPIRED` | token strict |
| `POST /api/auth/resend-verification` | Anonymous | email | accepted | رد موحد | email-abuse |
| `POST /api/auth/forgot-password` | Anonymous | email | accepted | رد موحد دائمًا | reset strict |
| `POST /api/auth/reset-password` | Anonymous | token,newPassword | reset + sessionsRevoked | password/token policy | reset strict |
| `POST /api/auth/change-password` | User + recent auth | current,new,CSRF | 204 | credential policy | sensitive |
| `POST /api/auth/change-email` | User + recent auth | newEmail,CSRF | pendingVerification | uniqueness غير مكشوف | sensitive |
| `GET /api/auth/oauth/google/start` | Anonymous/User | return target allowlisted | redirect | state/PKCE | oauth-start |
| `GET /api/auth/oauth/google/callback` | OAuth state | code,state | redirect آمن + session | issuer/audience/nonce | oauth-callback |
| `GET /api/account/profile` | User | — | profile + verification state | session/ownership | auth-read |
| `PATCH /api/account/profile` | User | allowed fields,CSRF | profile | allowlist/length/locale | auth-write |
| `POST /api/account/export` | User + recent auth | format,CSRF | jobId/status | `RECENT_AUTH_REQUIRED` | export strict |
| `GET /api/account/export/:jobId` | User | — | status أو signed download | owner scoped/expiry | export read |
| `POST /api/account/delete` | User + recent auth | confirmation,CSRF | deletion workflow status | subscription/retention policy | destructive |
| `POST /api/account/delete/cancel` | User + recent auth | CSRF | restored state إن مسموح | grace policy | destructive |

كل response خطأ يتبع العقد الحالي `{error, code, status, requestId}` دون details حساسة. لا تعاد provider errors أو stack.

## 9. تسلسل الإطلاق

### الدفعة 1: قرارات وعقود التهديد

- المناطق: ADRs، threat model، API contracts، data classification.
- الاختبارات: contract fixtures فقط، ولا route حي.
- rollback: حذف الوثائق/feature flag design بلا بيانات.
- القبول الأمني: اعتماد مالك للأدوار والجلسة والاحتفاظ والمزود المقترح.

### الدفعة 2: أساس configuration وsession primitives خلف flag

- المناطق المتوقعة: config، session store adapter، middleware غير موصول ببيانات المنتج.
- الاختبارات: cookie flags، rotation، expiry، revocation، CSRF، log redaction.
- rollback: تعطيل flag وإزالة cookie الجديدة؛ لا migration مستخدم.
- القبول: لا reuse لـ`createcv_anon` ولا tokens في العميل.

### الدفعة 3: registration/login backend في staging

- المناطق: auth routes/service/provider adapter، email abstraction.
- الاختبارات: enumeration، brute force، reset/verify one-time، OAuth state/PKCE إن اعتمد.
- rollback: إيقاف التسجيل وإبطال جلسات staging.
- القبول: مراجعة أمنية وlimits مستقلة وسجلات منزوعة الحساسية.

### الدفعة 4: واجهة الدخول والإعدادات الأساسية

- المناطق: HTML/CSS/i18n/modules جديدة بعد اعتماد التصميم.
- الاختبارات: a11y، RTL، mobile، errors، focus، no token storage.
- rollback: إخفاء نقاط الدخول مع بقاء الوضع المجهول.
- القبول: لا تغيير تلقائي للسيرة المؤقتة ولا حفظ دون consent.

### الدفعة 5: session/device management

- المناطق: session APIs وصفحة الأجهزة.
- الاختبارات: cross-user IDOR، logout one/all، password-change revocation.
- rollback: تعطيل إدارة الأجهزة مع إبقاء logout الآمن.
- القبول: ownership ذري وrecent-auth للعمليات الحساسة.

### الدفعة 6: account export/delete

- المناطق: jobs/workflows وواجهات confirmation.
- الاختبارات: اكتمال export، idempotent deletion، retries، retention exceptions.
- rollback: إيقاف بدء jobs جديدة دون فقد حالة jobs القائمة.
- القبول: إثبات حذف/تصدير كل مورد مملوك دون تسريب المحتوى في logs.

لا يبدأ أي batch تنفيذي قبل قرار المالك، ولا يجمع database migration وauth backend وUI في تغيير واحد.
