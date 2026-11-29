/**
 * The interface in Arabic. Typed as `Bundle`, so it cannot fall behind en.ts.
 *
 * This is not a translation of en.ts, and reading it beside en.ts line by line
 * will be misleading: en.ts fixes what each string must *do* for the student —
 * say what happened, then what to do; blame nobody; no "Error:" / "Failed to";
 * second person for what the student did, third person for what the program
 * did. The Arabic carries that job in its own register, which regularly means a
 * different clause order, one sentence where English has two, or a verb where
 * English has a noun. A line that matches the English word for word is the one
 * to be suspicious of.
 *
 * Four rules were applied to every line below, and they are the difference
 * between a translation that helps and one that isolates the student:
 *
 * 1. ENGLISH STAYS ENGLISH WHERE THE DOMAIN IS ENGLISH. Java, Python, C#,
 *    main, class, package, stdin, exit code, .zip, .java, Enter, Wi-Fi, PDF.
 *    A student who learns «رمز الخروج» cannot search for it, will not find it
 *    in a stack trace, and will not see it on their exam. Arabic carries the
 *    sentence; the term keeps the name it has everywhere else.
 * 2. WESTERN DIGITS. `3`, never `٣`. Line numbers, exit codes and columns sit
 *    beside code, and code has one numeral system.
 * 3. BIDI IS HANDLED AT THE SEAM, not left to luck. Any interpolated file name,
 *    path or version goes through `iso()` — see its note. A `models/` dropped
 *    raw into an Arabic sentence renders as `/models`, which is a path the
 *    student does not have.
 * 4. ورشة IS A WORD, NOT A BRAND TOKEN. It is a normal Arabic noun and it
 *    behaves like one: «فتحت ورشة مشروعًا آخر». What it is *not* is the subject
 *    of a stock failure formula — «تعذّر على ورشة …» on every unhappy line is a
 *    tic no Arabic writer has, and it also puts the app's name in front of a
 *    student who only wants to know what happened to their file. So the failure
 *    lines name the event instead: «لم يكتمل التنزيل»، «لم يُحفظ عملك».
 *
 * The vocabulary settled on, so new strings can join it: المخرجات for what a
 * program prints (the pair المدخلات/المخرجات is what the student's own
 * curriculum uses), «زر التشغيل» whenever a sentence points at the Run button
 * rather than labelling it, and «قالب» for a starter.
 */
import type { Bundle } from './en'

/**
 * First-strong isolate (U+2068 … U+2069) around interpolated text — bidi
 * otherwise resolves a neutral char like `/` by its surroundings, turning
 * `داخل models/` into `داخل /models`. FSI, not LRI: an Arabic project name
 * like «مشروعي» must still resolve RTL, and only first-strong detection gets
 * both cases right from one call.
 */
const iso = (s: string | number) => `⁨${s}⁩`

/**
 * File extensions, pre-isolated — unlike `Java`/`PDF` (strong-LTR, so they
 * render fine bare), `.zip` opens on a neutral full stop that resolves to
 * Arabic and renders reversed as «zip.». Every literal extension in this file
 * must go through one of these — a bare '.zip' in a string is a bug.
 */
const ZIP = iso('.zip')
const JAVA = iso('.java')
const PY = iso('.py')
/** The extensions, not the languages: `C` is `.c` and `H` is `.h`. */
const C = iso('.c')
const H = iso('.h')

/**
 * `C#`, isolated — same bug as `.zip` but trailing: the `#` takes the
 * paragraph's RTL direction and renders left of the `C`, so «أساسيات C#»
 * shows as «#C». Only tokens that open or close on punctuation need this;
 * `Java` or `scanf` don't, being strong-LTR at both ends.
 */
const CSHARP = iso('C#')

/**
 * Arabic counted nouns — «3 ملف» is as wrong as "3 file".
 *
 *   1  → ملف واحد          (mufrad)
 *   2  → ملفان             (muthanna)
 *   3–10 → 3 ملفات          (jamʿ qilla)
 *   11+  → 11 ملفًا          (tamyīz, singular accusative)
 *
 * Hundreds formally take the singular genitive but fold into 11+ here — a
 * reading nobody will notice, since counts here are just files in a project.
 *
 * Agreement travels with the count, so call sites below either put the verb
 * *before* it (stays singular regardless of number) or bake the adjective
 * into all four forms — e.g. `files()` plus a fixed adjective would wrongly
 * produce «ملف واحد جاهزة».
 */
function arCount(n: number, one: string, two: string, few: string, many: string): string {
  if (n === 1) return one
  if (n === 2) return two
  const mod = n % 100
  return mod >= 3 && mod <= 10 ? `${n} ${few}` : `${n} ${many}`
}

const files = (n: number) => arCount(n, 'ملف واحد', 'ملفان', 'ملفات', 'ملفًا')
const items = (n: number) => arCount(n, 'عنصر واحد', 'عنصران', 'عناصر', 'عنصرًا')
const results = (n: number) => arCount(n, 'نتيجة واحدة', 'نتيجتان', 'نتائج', 'نتيجةً')

/** Whole seconds as «42 ث» / «2 د 05 ث» — Western digits, like every number beside code. */
const clock = (s: number) => (s < 60 ? `${s} ث` : `${Math.floor(s / 60)} د ${String(s % 60).padStart(2, '0')} ث`)

export const AR: Bundle = {
  // ---- runtime bootstrap ----
  runtimeFirstRunNote: 'تنزيل لمرة واحدة — بعده يبدأ التشغيل فورًا، حتى بلا إنترنت.',
  phaseDownloadingLang: (lang) => `جارٍ تنزيل ${iso(lang)}`,
  phaseStartingLang: (lang) => `جارٍ تشغيل ${iso(lang)}`,
  phasePreparingCompiler: 'جارٍ تجهيز المترجم',
  phasePackages: 'جارٍ تنزيل الحزم التي يستوردها كودك',
  phaseBootNote: 'نجهّزها للتشغيل — قد يستغرق ذلك دقيقة في المرة الأولى، ثم تبقى جاهزة ما دامت هذه الصفحة مفتوحة.',
  phaseCompilerNote: 'تهيئة تحدث كلما فتحت ورشة، وقد تستغرق نصف دقيقة على الهاتف.',
  phaseCompileNote: 'أول ترجمة بعد فتح ورشة هي البطيئة، وما بعدها سريع.',
  phasePackagesNote: 'في المرة الأولى فقط — بعدها تُحمَّل من جهازك.',
  progressOf: (loaded, total) => `${iso(loaded)} من ${iso(total)}`,
  etaFewSeconds: 'بقيت ثوانٍ قليلة',
  etaSeconds: (s) => `بقي نحو ${s} ث`,
  etaMinute: 'بقيت دقيقة تقريبًا',
  etaMinutes: (m) => `بقي نحو ${m} د`,
  elapsedSeconds: (s) => clock(s),
  durationShort: (ms) => (ms < 10_000 ? `${(Math.max(ms, 100) / 1000).toFixed(1)} ث` : clock(Math.round(ms / 1000))),

  // ---- engine failures ----
  engineOffline: (lang) => `لم يكتمل تنزيل ${iso(lang)}. المرة الأولى وحدها تحتاج إلى إنترنت.`,
  engineOfflineHint: 'تأكّد من Wi-Fi وأعد المحاولة. شبكة المدرسة تحجب هذا التنزيل أحيانًا، فاسأل معلّمك.',
  engineIsolation: 'هذا المتصفّح يمنع ورشة من تشغيل البرامج التي تنتظر إجابتك.',
  engineIsolationHint: 'أعد تحميل الصفحة مرة واحدة. فإن بقي الحال، استخدم Chrome على Android أو على حاسوب.',
  engineBroken: (lang) => `تعثّر تجهيز ${iso(lang)}.`,
  engineBrokenHint: 'أعد المحاولة. وإن تكرّر الأمر، أعد تحميل الصفحة.',
  engineStuckHint: 'توقّف التجهيز عن التقدّم. أعد المحاولة، وإن توقّف ثانيةً فأعد تحميل ورشة.',
  packagesOffline: 'لم يكتمل تنزيل الحزم التي يستوردها برنامجك. المرة الأولى وحدها تحتاج إلى إنترنت.',
  engineLost: 'توقّف محرّك اللغة عن الاستجابة، فأغلقته ورشة. اضغط زر التشغيل لتبدأ من جديد.',
  engineRetry: 'أعد المحاولة',
  engineNamePage: 'المعاينة',
  engineNameUnknown: 'اللغة',
  engineDetails: 'التفاصيل',
  runUnsaved: `لم يُحفظ عملك على هذا الجهاز، فشُغّل ما هو ظاهر أمامك. صدّر ملف ${ZIP} لتحتفظ بنسخة.`,

  // ---- run lifecycle ----
  runOk: 'انتهى البرنامج. (exit code 0)',
  runFailed: (code) => `توقّف برنامجك قبل أن يكمل — exit code ${code}. السبب في الأسطر الحمراء أعلاه.`,
  runStopped: 'توقّف البرنامج. وملفاتك كلها محفوظة.',
  runFilesWritten: (paths) =>
    paths.length === 1 ? `حفظ برنامجك الملف ${paths[0]}.` : `حفظ برنامجك هذه الملفات: ${paths.join('، ')}.`,
  runFilesDeleted: (paths) =>
    paths.length === 1 ? `حذف برنامجك الملف ${paths[0]}.` : `حذف برنامجك هذه الملفات: ${paths.join('، ')}.`,
  runFilesSkipped: (paths) =>
    `كتب برنامجك ${paths.join('، ')}، لكن المشروع لا يحتفظ إلا بالملفات النصية حتى 1 MB.`,

  // ---- console ----
  consoleEmpty: 'شغّل كودك وستظهر مخرجاته هنا.',
  consoleRunning: 'برنامجك يعمل الآن، وستظهر مخرجاته هنا.',
  runQuietTitle: 'ما زال يعمل',
  runQuiet: (silence) =>
    `لم يطبع برنامجك شيئًا منذ ${iso(silence)}. قد يكون منشغلًا بحساب، أو عالقًا في حلقة — زر الإيقاف ينهيه.`,
  consoleCleared: 'مُسحت المخرجات.',
  consoleActionsMenu: 'إجراءات وحدة التحكم',

  // ---- preview surface ----
  previewTitle: 'المعاينة',
  previewEmpty: 'شغّل صفحتك وستظهر هنا.',
  viewPreview: 'المعاينة',
  viewConsole: 'وحدة التحكم',
  editorEmpty: 'اختر ملفًا من المستكشف وابدأ الكتابة.',
  truncated: 'أُخفيت الأسطر الأقدم (الحدّ 5000 سطر).',
  stdinQueued: 'سطرك محفوظ — برنامجك لم يطلب إدخالًا بعد.',
  stdinIdle: 'لا شيء يعمل الآن — اضغط زر التشغيل أولًا.',
  // Isolated: the input sits in the transcript's LTR line, which otherwise put
  // «Enter» after the Arabic at the far right — read last, but placed first.
  stdinWaitingPlaceholder: iso('اكتب هنا ثم Enter'),

  // ---- transcript controls ----
  copyOutput: 'نسخ المخرجات',
  copyOutputDone: 'نُسخت',
  copyOutputFailed: 'لم ينجح النسخ — حدّد النص وانسخه بنفسك.',
  clearOutput: 'مسح المخرجات',
  copySelection: 'نسخ',
  // "999+" is dropped, not translated — a `+` glued to a number in an RTL
  // badge renders on the wrong side, and the words already say it.
  newLines: (n) =>
    n > 999 ? 'أكثر من 999 سطرًا جديدًا' : arCount(n, 'سطر جديد', 'سطران جديدان', 'أسطر جديدة', 'سطرًا جديدًا'),
  jumpToLatest: 'الانتقال إلى الأحدث',
  showEarlier: (n) => `عرض ${n.toLocaleString('en')} سطرًا سابقًا`,

  // ---- status bar ----
  langJava: 'Java 17',
  langPython: 'Python 3.14',
  // Named the way the picker names their engines, not by the bare ending ("CS").
  langCSharp: 'C# · .NET 9',
  langC: 'C · clang 16',
  langPlain: 'نص عادي',
  langNone: 'لا ملف مفتوح',
  langImage: 'صورة',
  langBinary: 'ملف ثنائي',
  fileNotShownTitle: 'لا يمكن عرض هذا الملف في المحرّر',
  fileNotShownBody: 'ورشة تحرّر الملفات النصية. نزّله لتفتحه في تطبيق آخر.',
  fileKindImage: (ext) => `صورة ${iso(ext)}`,
  fileKindBinary: 'ملف ثنائي',
  statusBarNoEntry: 'لا نقطة بداية',
  statusBarIndent: (tabs, size) => (tabs ? `حجم الجدولة: ${size}` : `مسافات: ${size}`),
  indentMenuLabel: 'حجم عرض المسافة البادئة',
  indentAuto: 'تلقائي (2 على الشاشات الصغيرة)',
  cursorAt: (line, col) => `سطر ${line}، عمود ${col}`,

  // ---- entry point ----
  noEntry: `لم تجد ورشة من أين تبدأ. أضف ملف main${PY}، أو Java class فيها main method، ثم اضغط زر التشغيل.`,
  cannotRun: (entry) => `ورشة لا تعرف بعد كيف تشغّل ${iso(entry)}.`,

  // ---- cross-file search ----
  searchPlaceholder: 'بحث',
  searchHint: 'اكتب لتبحث في كل ملفات المشروع.',
  searchMatchCase: 'مطابقة حالة الأحرف',
  searchWholeWord: 'الكلمة بأكملها',
  searchNoResults: 'لا نتائج',
  // Aa and ab are the toggles' own printed labels — named, not described,
  // since the student can see them.
  searchNoResultsHint: 'جرّب كلمات أخرى، أو أوقف زرَّي Aa و ab.',
  searchSummary: (matches, fileCount) => `${results(matches)} في ${files(fileCount)}`,
  searchCapped: (n) => `تُعرض أول ${n} نتيجة — ضيّق بحثك لترى البقية.`,

  // ---- storage ----
  storageQuotaTitle: 'مساحة هذا الجهاز أوشكت على النفاد، وقد يتوقّف الحفظ.',
  storageQuotaHint: `احذف مشروعًا انتهيت منه، أو صدّر عملك في ملف ${ZIP}.`,
  storageFailedTitle: 'لا تستطيع ورشة حفظ ملفاتك على هذا الجهاز الآن.',
  storageFailedHint: `واصل عملك — لم يضِع شيء — لكن صدّر ملف ${ZIP} قبل أن تغلق هذه الصفحة.`,
  storageMemoryTitle: 'هذا المتصفّح يمنع ورشة من حفظ الملفات، فعملك يبقى ما دامت هذه الصفحة مفتوحة.',
  storageMemoryHint: `صدّر ملف ${ZIP} قبل أن تغادر. غالبًا السبب هو التصفّح الخاص.`,
  storageEvictedTitle: 'لم يعد المشروع الذي كان مفتوحًا موجودًا، ففتحت ورشة مشروعًا آخر.',
  storageEvictedHint: `بعض المتصفّحات تحذف ملفات المواقع التي لم تفتحها منذ مدة. صدّر ملف ${ZIP} لتحتفظ بنسخة.`,
  storageExportNow: `تصدير ${ZIP}`,
  saveFailed: `لم يُحفظ عملك على هذا الجهاز. صدّر ملف ${ZIP} لتحتفظ بنسخة.`,
  multiTabTitle: 'ورشة مفتوحة في صفحة أخرى.',
  multiTabHint: 'اعمل في صفحة واحدة فقط، وإلا كتبت الصفحة الأخرى فوق ما تكتبه هنا.',

  // ---- the start panel ----
  welcomeNewFile: 'ملف جديد',
  welcomeNewProject: 'ابدأ من قالب',
  welcomeNewProjectBlurb: 'اختر لغة، ثم قالبًا على قدر مستواك.',
  welcomeImport: 'استيراد…',
  welcomeStartProject: 'ابدأ مشروعًا',
  welcomeRecent: 'آخر المشاريع',
  welcomeRecentEmpty: 'ستظهر هنا المشاريع التي تنشئها.',
  // The count carries its own adjective: «لغتان جاهزة» is as wrong as it looks.
  welcomeLanguagesReady: (n) =>
    `${arCount(n, 'لغة واحدة جاهزة', 'لغتان جاهزتان', 'لغات جاهزة', 'لغةً جاهزة')} · والمزيد قريبًا`,

  // ---- الرئيسية / شاشة المشاريع ----
  homeTitle: 'مشاريعك',
  homeContinue: 'تابِع من حيث توقّفت',
  homeAll: 'كل المشاريع',
  homeOpen: 'فتح',
  homeFacts: (lang, n) => [lang ? iso(lang) : null, files(n)].filter(Boolean).join(' · '),
  homeNotebook: 'دفتر',
  homeCurrentlyOpen: 'مفتوح الآن',
  homeDuplicate: 'إنشاء نسخة',
  homeDupSuffix: 'نسخة',
  a11yHome: 'الرئيسية',
  noteProjectDuplicated: (name) => `أُنشئت نسخة باسم «${name}».`,
  homeSearchPlaceholder: 'ابحث في مشاريعك',
  homeNoMatches: (q) => `لا مشاريع تطابق «${q}».`,
  homeSortBy: 'ترتيب',
  homeSortRecent: 'الأحدث',
  homeSortName: 'الاسم',
  homeSortCreated: 'تاريخ الإنشاء',
  homePin: 'تثبيت في الأعلى',
  homeUnpin: 'إلغاء التثبيت',
  a11yPinned: 'مثبَّت',
  // ---- زر الحساب في الرئيسية (المقطع 2) + شارات المزامنة السحابية على البطاقات (المقطع 4) ----
  homeSignIn: 'تسجيل الدخول',
  homeAccount: (email: string) => `الحساب — ${email}`,
  homeCloudSynced: 'محفوظ في حسابك',
  homeCloudOnly: 'في حسابك',
  homeCloudDownload: 'تنزيل إلى هذا الجهاز',
  homeCloudDelete: 'حذف من الحساب',
  homeCloudSeeding: 'يجري الحفظ…',
  homeCloudFull: 'المساحة ممتلئة',
  homeCloudUntitled: 'مشروع بلا اسم',
  homeEmptySignedOut: 'لديك حساب؟ سجّل الدخول لعرض مشاريعك.',
  homeCloudSavedSignedOut: 'سجّل الدخول للمزامنة',
  homeCloudOtherAccount: 'حساب آخر',
  noteCloudOpenFailed: 'تعذّر فتح هذا المشروع من حسابك. تحقق من اتصالك وحاول مرة أخرى.',
  noteCloudDeleteFailed: 'تعذّر حذف هذا المشروع من حسابك. تحقق من اتصالك وحاول مرة أخرى.',

  // ---- the New-project template picker ----
  pickerTitle: 'مشروع جديد',
  pickerLangIntro: 'اختر لغة لترى قوالبها، ويمكنك تسمية المشروع لاحقًا.',
  pickerReadyHeading: 'جاهزة للتشغيل',
  pickerSoonHeading: 'قريبًا',
  pickerSoonNote: 'ورشة تشغّل كل شيء على جهازك، فكل لغة تحتاج محرّكها الخاص. وهذه في الطريق.',
  pickerSoonBadge: 'قريبًا',
  pickerSoonLabel: (lang) => `${iso(lang)} — قريبًا`,
  pickerBack: 'كل اللغات',
  pickerChooseTemplate: (lang) => `اختر قالب ${iso(lang)}`,
  pickerBlank: 'أو ابدأ بملف فارغ',
  pickerOr: 'أو',
  pickerImport: `استيراد ملفات أو ملف ${ZIP}`,
  pickerImportHint: `ملفات، أو مجلّد، أو ملف ${ZIP}.`,
  pickerSignInHint: 'لديك مشاريع محفوظة في حساب؟',
  levelEmpty: 'فارغ',
  levelBeginner: 'مبتدئ',
  levelIntermediate: 'متوسّط',
  levelAdvanced: 'متقدّم',
  templateManifest: (fileCount, entry) => `${files(fileCount)} · ${iso(entry)}`,

  // ---- install to the home screen ----
  installAction: 'تثبيت ورشة',
  // Both names given: the student has to find these rows in a Safari menu that
  // is Arabic on an Arabic device and English on an English one.
  installIos:
    'على iPhone و iPad: اضغط «مشاركة» (Share)، ثم «إضافة إلى الشاشة الرئيسية» (Add to Home Screen)، لتُفتح ورشة بعدها كأي تطبيق.',

  // ---- import / export ----
  importTitle: `استيراد ملفات أو ملف ${ZIP}`,
  importIntro: `أدخِل ملفات مفردة، أو مجلّدًا كاملًا، أو ملف ${ZIP} صدّرته من ورشة — كل شيء يبقى على جهازك.`,
  importDropHint: `أفلت ملفات أو مجلّدًا أو ملف ${ZIP} هنا، أو`,
  importReplaces: (n) => `سيحلّ هذا محلّ ${files(n)} لديك الآن. صدّر ملف ${ZIP} أولًا إن أردت الاحتفاظ بعملك.`,
  importEmpty: 'لا شيء للاستيراد — لا ملفات نصية فيما اخترته. حاول مرة أخرى.',
  importUnreadable: (detail) => `تعذّر فتحه. (${iso(detail)})`,
  importSkipped: (n) => `تُرك ${items(n)} — ورشة تستورد الملفات النصية فقط.`,
  imported: (name, n) => `استُورد ${iso(name)} — ${files(n)}.`,
  exported: (name, n) => `صُدّر ${iso(name)} — ${files(n)}.`,
  importReading: 'جارٍ القراءة…',
  importChooseFiles: 'اختر ملفات',
  importChooseFolder: 'اختر مجلّدًا',
  importDefaultName: 'ملفات مستوردة',
  importReplaceFiles: 'استبدال الملفات',
  importAction: 'استيراد',
  // The adjective is inside the count for agreement — see arCount's note.
  importPicked: (n) => `${arCount(n, 'ملف واحد جاهز', 'ملفان جاهزان', 'ملفات جاهزة', 'ملفًا جاهزًا')} للاستيراد.`,
  importReplaceTitle: 'استيراد مشروع',
  importReplaceIntro: `استبدل هذا المشروع كلّه بالملفات أو المجلّد أو ملف ${ZIP} الذي تختاره. لإضافة ملف إلى هذا المشروع بدلًا من ذلك، استخدم «إضافة ملفات…» في المستكشف.`,

  // ---- add files to the open project (Explorer) ----
  explorerAddFiles: 'إضافة ملفات…',
  explorerAddFilesTo: (dir) => (dir ? `إضافة ملفات إلى ${iso(dir)}` : 'إضافة ملفات'),
  explorerDropHere: (dir) => (dir ? `أفلِت للإضافة إلى ${iso(dir)}` : 'أفلِت للإضافة إلى المشروع'),
  addConflictTitle: (n, name) => (n === 1 ? `«${iso(name)}» موجود بالفعل` : `${files(n)} موجودة بالفعل`),
  addConflictBody: (names, more) =>
    `${names.length > 1 ? `${names.map(iso).join('، ')}${more ? ' وغيرها' : ''}. ` : ''}«الاحتفاظ بالاثنين» يضيف نسخة مرقّمة بجانب الأصل.`,
  addKeepBoth: 'الاحتفاظ بالاثنين',
  addReplace: 'استبدال',
  // A verbal noun, like its two neighbours («الاحتفاظ بالاثنين»، «استبدال»).
  addSkip: 'تخطّي',
  added: (n, dir) => (dir ? `أُضيف ${files(n)} إلى ${iso(dir)}.` : `أُضيف ${files(n)}.`),
  addedNone: 'لم يُضَف شيء.',
  addSkipped: (n) => `تُرك ${files(n)} — المشروع يحفظ الملفات النصية فقط (كود، CSV، JSON، …).`,

  // ---- accessible names for the chrome ----
  a11yActivityBar: 'شريط الأنشطة',
  a11yExplorer: 'المستكشف',
  a11ySearch: 'بحث',
  a11yExtensions: 'الإضافات',
  a11yManage: 'إدارة',
  a11yBreadcrumbs: 'مسار التنقّل',
  a11yDismiss: 'إغلاق',
  a11yToggleSidebar: 'إظهار الشريط الجانبي أو إخفاؤه',
  a11yTogglePanel: 'إظهار اللوحة أو إخفاؤها',
  a11yMoreActions: 'إجراءات أخرى',
  a11yResizeOutput: 'تغيير حجم لوحة المخرجات',
  a11yProgramOutput: 'مخرجات البرنامج',
  a11yProgramInput: 'مدخلات البرنامج',
  a11yProjectFiles: 'ملفات المشروع',
  a11yUnsavedChanges: 'تغييرات غير محفوظة',
  a11yAppMenu: 'قائمة التطبيق',
  a11yQuickOpen: 'الفتح السريع',
  a11yQuickOpenResults: 'نتائج الفتح السريع',
  a11ySearchFilesByName: 'البحث عن الملفات بالاسم',
  a11ySearchResults: 'نتائج البحث',
  a11yFileToRun: 'الملف الذي يُشغَّل',
  a11yFileToRunHint: 'اختر الملف الذي يبدأ منه التشغيل',
  a11yOutputView: 'لوحة المخرجات',
  a11yStatusBar: 'شريط الحالة',
  a11yOpenFiles: 'الملفات المفتوحة',
  a11yFiles: 'الملفات',
  a11yConsole: 'وحدة التحكم',
  a11yViewScale: 'حجم العرض',
  a11yGoToLine: 'الانتقال إلى سطر',
  a11ySmallerText: 'تصغير الخط',
  a11yBiggerText: 'تكبير الخط',

  // ---- explorer ----
  explorerTitle: 'المستكشف',
  explorerEmpty: 'لا ملفات بعد',
  explorerNewFile: 'ملف جديد…',
  explorerNewFolder: 'مجلّد جديد…',
  explorerOpen: 'فتح',
  explorerRename: 'إعادة تسمية…',
  explorerDownload: 'تنزيل الملف',
  explorerDelete: 'حذف',
  explorerCopyPath: 'نسخ المسار',
  explorerCollapse: 'طيّ المجلّدات',
  explorerNewFilePlaceholder: 'اسم الملف الجديد',
  explorerNewFolderPlaceholder: 'اسم المجلّد الجديد',
  explorerNewFolderAction: 'مجلّد جديد',
  explorerShowStarters: 'اعرض القوالب',
  explorerEmptyBody: `أنشئ ملفًا لتبدأ. يكفي أن ينتهي اسمه بـ ${PY} أو ${JAVA} حتى تعرف ورشة كيف تشغّله.`,
  explorerActionsMenu: 'إجراءات المستكشف',
  explorerRowActions: (name) => `إجراءات ${iso(name)}`,

  // ---- editor ----
  editorNoFile: 'لا ملف مفتوح',
  editorBrowseFiles: 'تصفّح الملفات',

  // ---- static analysis / diagnostics (editor/lint.ts) ----
  lintSyntax: 'هنا شيء غير مكتمل أو في غير موضعه، فتعذّرت قراءة هذا الجزء بعد.',
  lintJavaStringEquals: `${iso('==')} يتحقّق من كون النصّين هما الكائن نفسه، وهذا نادرًا ما يكون مقصودك. استخدم ${iso('.equals()')} لمقارنة ما يقولانه.`,
  lintJsLooseEquals: `${iso('==')} يحوّل الطرفين قبل المقارنة، وقد يفاجئك ذلك. ${iso('===')} يقارن القيمة والنوع معًا.`,
  lintPyPrint2: `في بايثون 3، ${iso('print')} دالة، فما تطبعه يوضع داخل ${iso('print( )')}. مكتوبًا هكذا لن يعمل السطر.`,
  lintPyEqNone: `تحقّق من ${iso('None')} بـ${iso('is')} لا ${iso('==')}. هذا هو السؤال الذي تقصده هنا فعلًا.`,
  lintFixEquals: `استخدم ${iso('.equals()')}`,
  lintFixStrictEquals: (op) => `استخدم ${iso(op)}`,
  lintFixIsNone: (keyword) => `استخدم ${iso(keyword)}`,
  lintFixPrintCall: `أعد كتابتها بالشكل ${iso('print( )')}`,
  // ---- structural scan (editor/structuralScan.ts, the Beginner helper) ----
  lintBracketUnclosed: (open, close) => `فتحت ${iso(open)} هنا ولم يُغلق. أضف ${iso(close)} المقابل حيث ينبغي أن ينتهي.`,
  lintFixAddBracket: (close) => `أضف ${iso(close)}`,
  lintBracketStray: (ch) => `ليس قبل ${iso(ch)} هذا قوسٌ يفتحه. احذفه، أو أضف القوس الذي يغلقه.`,
  lintFixRemove: (ch) => `احذف ${iso(ch)}`,
  lintBracketMismatch: (ch) => `${iso(ch)} هذا يغلق نوعًا مختلفًا عن القوس المفتوح الآن. تأكّد أنّ كل زوج متقابل.`,
  lintStringUnterminated: 'هذا النص بلا علامة اقتباس تُغلقه، فامتدّ إلى آخر السطر. أضف علامة الاقتباس التي تُنهيه.',
  lintFixCloseString: 'أغلق الاقتباس',
  lintCharLiteral: `الاقتباس المفرد في Java يسع حرفًا واحدًا فقط. للكلمة أو الجملة استخدم الاقتباس المزدوج ${iso('" "')}.`,
  lintFixDoubleQuotes: `استخدم ${iso('" "')}`,
  lintMissingColon: `كتلة كهذه تُفتح بـ ${iso(':')}. ضع ${iso(':')} في آخر السطر، قبل جسمها المُزاح.`,
  lintFixAddColon: `أضف ${iso(':')}`,
  lintCaseTypo: (wrong, right) => `Java تُفرّق بين ${iso(wrong)} و${iso(right)} بحجم الحرف. الصنف الذي تقصده هو ${iso(right)}.`,
  lintFixUseCase: (right) => `استخدم ${iso(right)}`,
  lintMissingSemicolon: `هذا السطر يُنهي جملة، والجملة في Java تنتهي بـ ${iso(';')}. أضفها هنا.`,
  lintFixAddSemicolon: `أضف ${iso(';')}`,
  statusBarProblems: (errors, warnings) => {
    const parts: string[] = []
    if (errors) parts.push(arCount(errors, 'خطأ واحد', 'خطآن', 'أخطاء', 'خطأً'))
    if (warnings) parts.push(arCount(warnings, 'تحذير واحد', 'تحذيران', 'تحذيرات', 'تحذيرًا'))
    return parts.join('، ')
  },
  a11yProblems: 'عرض المشاكل',

  // ---- the two "this went badly" screens ----
  capabilityTitle: 'ورشة لا تعمل في هذا المتصفّح',
  capabilityStillDo: 'ما يمكنك فعله هنا',
  capabilityWhatToTry: 'جرّب هذا',
  capabilityTryBody:
    'افتح ورشة في Chrome على هاتف أو جهاز لوحي بنظام Android، أو في Chrome أو Edge أو Safari على حاسوب — فهذه تشغّل Java و Python.',
  capabilityReload: 'أعد التحميل وتحقّق مجددًا',
  capWasm: 'هذا المتصفّح لا يشغّل WebAssembly، وورشة تحتاجه لتشغيل Java و Python. لن تعمل ورشة هنا.',
  capWorkers: 'هذا المتصفّح لا يشغّل المهام في الخلفية، وورشة تحتاجها لتشغيل كودك.',
  capOpfs: `هذا المتصفّح لا يحفظ الملفات على جهازك، فسيضيع عملك عند إغلاق الصفحة. صدّر ملف ${ZIP} قبل أن تغادر.`,
  capIsolationMobile: 'حدّث Android System WebView أو نظام iOS، ثم افتح ورشة مجددًا لتشغيل Python وC وC# واستخدام المنقّح. يمكنك مواصلة تعديل مشاريعك وتصديرها.',
  capIsolation:
    'قد لا يعمل الإدخال التفاعلي لبرامج Java و Python في هذا المتصفّح بعد. أعد تحميل الصفحة مرة واحدة، فإن ظلّ برنامجك لا يقبل ما تكتبه، استخدم Chrome على Android أو على حاسوب.',
  capStillWorks: ['كتابة الكود وقراءته في المحرّر', 'إنشاء الملفات وإعادة تسميتها وحذفها', `تصدير مشروعك في ملف ${ZIP}`],
  crashTitle: 'توقّفت ورشة عن العمل',
  crashBody: 'حدث خلل في ورشة. ملفاتك ما زالت محفوظة على هذا الجهاز، وإعادة تحميل الصفحة كفيلة بإعادتها.',
  crashReload: 'أعد تحميل ورشة',
  crashForgetLayout: 'أعد التحميل مع إعادة ضبط التخطيط',
  crashWhatWentWrong: 'ما الذي حدث',

  // ---- the engine's loading phases ----
  phaseDownloading: 'جارٍ تنزيل اللغة',
  phaseUnpacking: 'جارٍ فكّ الحزمة',
  phaseStarting: 'جارٍ البدء',
  phaseCompiling: 'جارٍ ترجمة كودك',

  // ---- quick input ----
  quickCommandsPlaceholder: 'اكتب اسم الأمر الذي تريد تنفيذه',
  quickLinePlaceholder: 'اكتب رقم السطر الذي تريد الانتقال إليه',
  quickProjectsPlaceholder: 'ابحث عن مشروع سابق بالاسم',
  quickOpenFileFirst: 'افتح ملفًا أولًا، ثم اكتب رقم السطر.',
  quickNoResults: 'لا نتائج مطابقة',
  quickFilesPlaceholder: 'ابحث عن ملف بالاسم (أضف : للانتقال إلى سطر، و > لتنفيذ أمر)',
  quickLineRange: (lines, current) =>
    `اكتب رقم سطر بين 1 و ${lines} للانتقال إليه${current != null ? ` (أنت الآن في السطر ${current})` : ''}.`,

  // ---- run bar / run control ----
  runAction: 'تشغيل',
  stopAction: 'إيقاف',
  runPreparing: 'جارٍ التجهيز…',
  outputRestore: 'استعادة لوحة المخرجات',
  outputMaximize: 'تكبير لوحة المخرجات',
  outputHide: 'إخفاء المخرجات',
  outputShow: 'إظهار المخرجات',
  runWhat: (what) => `تشغيل ${iso(what)}`,
  stopWhat: (what) => `إيقاف ${iso(what)}`,
  runTipRun: (what, shortcut) => `تشغيل ${iso(what)} (${iso(shortcut)})`,
  runTipStop: (shortcut) => `إيقاف البرنامج (${iso(shortcut)})`,
  runTipStopPreparing: (shortcut) => `إيقاف تجهيز اللغة (${iso(shortcut)})`,
  statusBarRunStarts: (entry) => `التشغيل يبدأ من ${iso(entry)}`,

  // ---- the status pill's seven states ----
  pillReady: 'جاهزة',
  pillRunning: 'قيد التشغيل',
  pillWaiting: 'بانتظارك',
  pillFinished: 'انتهى',
  pillFailed: 'توقّف مبكرًا',
  pillStopped: 'أوقفته أنت',
  pillDownloading: 'جارٍ التنزيل',
  pillUnpacking: 'جارٍ فكّ الحزمة',
  pillStarting: 'جارٍ البدء',
  pillCompiling: 'جارٍ الترجمة',

  // ---- tabs ----
  tabsCloseOthers: 'إغلاق الأخرى',
  tabsCloseAll: 'إغلاق الكل',
  tabsClose: (name) => `إغلاق ${iso(name)}`,
  tabsCloseUnsaved: (name) => `إغلاق ${iso(name)} (غير محفوظ)`,
  tabsMore: 'المزيد',
  mdPreviewOpen: 'فتح المعاينة بجانب المحرر',
  mdPreviewClose: 'إغلاق المعاينة',
  mdPreviewTitle: (name: string) => `معاينة ${name}`,
  mdPreviewEmpty: 'لا شيء لمعاينته بعد — ابدأ الكتابة وسيظهر هنا.',
  csvRows: (rows: number, cols: number) => `${rows.toLocaleString('en')} صف × ${cols} عمود`,
  csvShowingFirst: (shown: number, total: number) => `تُعرض أول ${shown.toLocaleString('en')} صف من ${total.toLocaleString('en')}.`,
  csvSortBy: (col: string) => `ترتيب حسب ${col}`,
  csvFilter: 'تصفية الصفوف',
  consoleFigure: (n: number) => `الشكل ${n}`,
  consoleFigureSave: 'حفظ الصورة',
  consoleFigureOpen: 'فتح الصورة في علامة تبويب جديدة',

  // ---- file and folder names the student types ----
  nameEmpty: 'الاسم فارغ.',
  nameSlashEnds: 'الاسم لا يبدأ بـ "/" ولا ينتهي بها.',
  namePathInvalid: 'هذا المسار لا يصلح.',
  nameBadCharacter: 'في هذا الاسم حرف لا تقبله الملفات.',
  nameTooLong: 'هذا الاسم أطول من اللازم.',
  nameNeedsStem: (ext) => `اكتب اسمًا قبل ${iso(`"${ext}"`)}.`,
  nameDotStart: 'الاسم لا يبدأ بنقطة.',
  nameDotEnd: 'الاسم لا ينتهي بنقطة أو مسافة.',
  nameTaken: (name) => `هنا «${iso(name)}» بالفعل.`,
  pathExists: (path) => `${iso(path)} موجود بالفعل.`,

  dlgNoExtTitle: (name) => `${iso(`«${name}»`)} بلا نوع`,
  dlgNoExtBody: 'لن يعمل، وسيبقى نصًّا عاديًا. أتضيف نوعًا؟',
  dlgNoExtKeep: (name) => `أبقِ ${iso(`«${name}»`)}`,

  // ---- dialogs ----
  dlgNewFileTitle: 'ملف جديد',
  dlgNewFolderTitle: 'مجلّد جديد',
  dlgInside: (dir) => `داخل ${iso(`${dir}/`)}`,
  dlgInRoot: 'في جذر المشروع',
  // Example file and folder names: code, so untranslated.
  dlgFilePlaceholder: `Main${JAVA}`,
  dlgFolderPlaceholder: 'models',
  dlgCreate: 'إنشاء',
  dlgOk: 'حسنًا',
  dlgCancel: 'إلغاء',
  dlgClose: 'إغلاق',
  dlgDone: 'تم',
  dlgRenameFileTitle: 'إعادة تسمية الملف',
  dlgRenameFolderTitle: 'إعادة تسمية المجلّد',
  dlgRename: 'إعادة تسمية',
  dlgDeleteFileTitle: 'حذف هذا الملف؟',
  dlgDeleteFolderTitle: 'حذف هذا المجلّد؟',
  dlgDeleteFileBody: (path) => `سيُحذف ${iso(path)}، ولا رجعة في هذا.`,
  dlgDeleteFolderBody: (path) => `سيُحذف ${iso(path)} وكل ما بداخله، ولا رجعة في هذا.`,
  dlgDelete: 'حذف',
  dlgEmptyTitle: 'إفراغ هذا المشروع؟',
  dlgEmptyWhat: 'إفراغ المشروع',
  dlgEmptyOk: 'أفرغه',
  // `what` arrives already translated (today: «إفراغ المشروع»), so it heads the
  // sentence as a verbal noun: «إفراغ المشروع يحذف 4 ملفات…».
  dlgReplaceBody: (what, fileCount) =>
    `${what} يحذف ${files(fileCount)} لديك الآن في ورشة. صدّر ملف ${ZIP} أولًا إن أردت الاحتفاظ بعملك.`,
  dlgNewProjectTitle: 'مشروع جديد',
  dlgNewProjectFrom: (template) => `مشروع جديد من «${iso(template)}»`,
  dlgProjectName: 'اسم المشروع',
  dlgProjectNameRequired: 'اكتب اسمًا للمشروع.',
  dlgRenameProjectTitle: 'إعادة تسمية المشروع',
  dlgDeleteProjectTitle: (name) => `حذف «${iso(name)}»؟`,
  // Verb first, so one form agrees with «ملف واحد» and with «5 ملفات» alike.
  dlgDeleteProjectBody: (fileCount) =>
    `${fileCount ? `سيُحذف معه ${files(fileCount)}. ` : ''}لا رجعة في هذا. صدّر ملف ${ZIP} أولًا إن أردت الاحتفاظ بعملك.`,
  dlgDeleteCloudBody: 'سيُحذف من حسابك على كل الأجهزة. لا رجعة في هذا.',
  aboutTitle: 'ورشة',
  aboutBody: `ورشة للكود — Java و Python و ${CSHARP} والويب، كلها داخل متصفّحك. وملفاتك تبقى على هذا الجهاز.`,
  aboutVersion: (version) => `الإصدار ${iso(version)}`,

  // ---- toasts ----
  noteShareBroken: 'وصل رابط المشاركة تالفًا أو ناقصًا — اطلب رابطًا جديدًا.',
  noteShareSaveFailed: 'لم يُحفظ المشروع المشارَك على هذا الجهاز.',
  noteProjectReady: (name, fileCount) => `«${iso(name)}» جاهز — ${files(fileCount)}.`,
  noteProjectReadyBare: (name) => `«${iso(name)}» جاهز.`,
  noteShareDuplicate: (name) => `هذا المشروع عندك بالفعل دون تغيير، ففُتح «${iso(name)}».`,
  noteAlreadyFormatted: 'الملف منسّق بالفعل.',
  noteFormatted: 'نُسّق الملف.',
  noteFormatNeedsPython: 'شغّل هذا الملف مرة ليُحمَّل Python، وبعدها يعمل التنسيق.',
  noteFormatFailed: 'لم يُنسَّق هذا الملف.',

  // ---- Extensions view (sidebar: enable/disable built-in editor features) ----
  extensionsTitle: 'الإضافات',
  extCategoryAppearance: 'المظهر',
  extCategoryFormatting: 'التنسيق',
  extCategoryLearning: 'التعلّم',
  extBeginnerHelperName: 'مساعد المبتدئ',
  extBeginnerHelperDesc: 'يرصد أخطاء المبتدئين الشائعة وأنت تكتب — قوسًا بلا نظير، ونقطتين ناقصتين، واقتباسًا لم يُغلق — فيشرح كلًّا منها ويصلحه بلمسة واحدة.',
  extRainbowBracketsName: 'أقواس ملوّنة',
  extRainbowBracketsDesc: 'يلوّن كل زوج من الأقواس بلون يوافق عمقه، فترى أيّ قوس إغلاق يقابل أيّ قوس فتح.',
  extIndentGuidesName: 'خطوط الإزاحة',
  extIndentGuidesDesc: 'يرسم خطًا رفيعًا عند كل مستوى إزاحة، ليبقى تراصف الكتل واضحًا أمامك وأنت تقرأ.',
  extIndentRainbowName: 'إزاحة ملوّنة',
  extIndentRainbowDesc: 'يصبغ كل مستوى إزاحة بلون يتناوب مع ما قبله، ويفيدك خاصةً مع الكود الكثير التداخل.',
  extFormatOnSaveName: 'التنسيق عند الحفظ',
  extFormatOnSaveDesc: 'يُعيد تنسيق الملف تلقائيًا كلما حفظت. وما لا يعرف تنسيقه بعد يتركه كما هو دون إزعاج.',
  extEnableLabel: (name: string) => `تفعيل ${name}`,
  noteGenerated: 'تم التوليد.',
  noteGenerateExists: 'هذا الكود موجود في الصف بالفعل.',
  noteGenerateNoClass: 'ضع المؤشر داخل صف أولًا.',
  noteGenerateSyntax: 'صحّح الأخطاء النحوية أولًا، ثم ولّد.',
  noteGenerateFailed: 'تعذّر توليد كود لهذا الملف.',
  noteImageCopied: 'نُسخت الصورة — الصقها أينما شئت.',
  noteImageDownloaded: 'نُزّلت الصورة.',
  noteImageFailed: 'لم تُنشأ صورة لهذا الملف.',
  noteFileDownloaded: (name) => `نُزّل ${iso(name)}.`,
  noteFileDownloadFailed: 'لم يُنزَّل هذا الملف.',
  noteLinkTooBig: `هذا المشروع أكبر من أن يتّسع له رابط — صدّره في ملف ${ZIP}.`,
  noteLinkCopied: 'نُسخ الرابط — وفتحه يعيد إنشاء هذا المشروع.',
  noteLinkCopyFailed: 'لم يُنسخ الرابط.',
  notePdfMaking: 'جارٍ إنشاء ملف PDF…',
  notePdfDownloaded: 'نُزّل ملف PDF.',
  notePdfFailed: 'لم يُنشأ ملف PDF.',
  noteProjectEmptied: 'أُفرغ المشروع.',
  noteProjectNameTaken: 'عندك مشروع بهذا الاسم بالفعل.',
  noteProjectCreateFailed: 'لم يُنشأ هذا المشروع.',
  noteProjectDeleted: (name) => `حُذف «${iso(name)}».`,
  noteProjectDeleteFailed: (name) => `لم يُحذف «${iso(name)}». ما زال موجودًا، فأعد المحاولة.`,
  noteTemplateReady: (name, fileCount) => `${iso(name)} جاهز — ${files(fileCount)}.`,
  noteMigrated: (fileCount) => `أصبح ${files(fileCount)} في مشروع يمكنك تسميته والتنقّل بينه وبين غيره.`,
  noteMigrationKept: 'لم يكتمل نقل ملفاتك إلى مشروع، فتُركت كما هي تمامًا.',
  defaultSharedName: 'مشروع مشارَك',
  defaultProjectName: 'مشروع ورشة',

  // ---- the menu bar ----
  menuFile: 'ملف',
  menuNewFile: 'ملف جديد…',
  menuNewProject: 'مشروع جديد…',
  menuOpenRecent: 'المشاريع الأخيرة',
  menuAllProjects: 'كل المشاريع',
  menuImportZip: 'استيراد مشروع…',
  menuExportZip: `تصدير كملف ${ZIP}`,
  menuSaveAll: 'حفظ الكل',
  menuRenameProject: 'إعادة تسمية المشروع…',
  menuEmptyProject: 'إفراغ المشروع…',
  menuDeleteProject: 'حذف المشروع…',
  menuEdit: 'تحرير',
  menuUndo: 'تراجع',
  menuRedo: 'إعادة',
  menuFind: 'بحث…',
  menuFindInFiles: 'بحث في الملفات…',
  menuView: 'عرض',
  menuToggleExplorer: 'إظهار/إخفاء المستكشف',
  menuToggleConsole: 'إظهار/إخفاء وحدة التحكم',
  menuBiggerText: 'تكبير الخط',
  menuSmallerText: 'تصغير الخط',
  // Text size and view scale are different controls — الخط names the code
  // font, الواجهة names everything around it.
  menuZoomIn: 'تكبير الواجهة',
  menuZoomOut: 'تصغير الواجهة',
  menuResetZoom: 'إعادة ضبط حجم الواجهة',
  // Literal screen edges, not reading order — in RTL «اليسار» is still the
  // left of the screen.
  menuRunOnLeft: 'زر التشغيل على اليسار',
  menuRunOnRight: 'زر التشغيل على اليمين',
  menuRun: 'تشغيل',
  menuRunEntry: (entry) => `تشغيل ${iso(entry)}`,
  menuStop: 'إيقاف',
  menuFormatFile: 'تنسيق الملف',
  menuGenerate: 'توليد…',
  menuCut: 'قص',
  menuCopy: 'نسخ',
  menuPaste: 'لصق',
  menuSelectAll: 'تحديد الكل',
  menuExplain: (word) => `شرح «${iso(word)}»`,
  menuHelp: 'مساعدة',
  menuAbout: 'عن ورشة',
  menuCommandPalette: 'لوحة الأوامر…',
  menuViewScale: 'حجم العرض',
  menuEditorTextSize: 'حجم خط المحرر',

  // ---- قائمة المشاركة ----
  // كل طريقة يخرج بها العمل من ورشة، بالكلمات نفسها أينما ظهرت. الصف يقول ماذا
  // ينتج، والعنوان فوقه يقول على أي شيء يعمل.
  menuShare: 'مشاركة',
  menuShareImage: 'مشاركة كصورة…',
  menuShareLink: 'مشاركة كرابط…',
  menuSharePdf: 'مشاركة كملف PDF…',
  menuDownloadFile: 'تنزيل الملف',
  menuGroupThisFile: 'هذا الملف',
  menuGroupThisProject: 'هذا المشروع',
  menuGroupLiveSession: 'الجلسة المباشرة',
  menuGroupAccount: 'الحساب',
  menuGroupSettings: 'الإعدادات',
  menuProjectOpenHint: 'مفتوح',
  menuLanguage: 'اللغة',
  menuBack: 'رجوع',

  // ---- the command palette ----
  // The category before the colon matches the menu bar's word, so a student
  // who saw it there can find it here.
  cmdCloseQuickInput: 'إغلاق الإدخال السريع',
  cmdCloseDrawer: 'إغلاق درج الملفات',
  cmdFileNewFile: 'ملف: ملف جديد…',
  cmdFileSaveAll: 'ملف: حفظ الكل',
  cmdFileFormat: 'ملف: تنسيق المستند',
  cmdPreviewToSide: 'فتح المعاينة بجانب المحرر',
  cmdPreviewOpen: 'فتح المعاينة',
  cmdFileShareImage: 'مشاركة: الملف كصورة…',
  cmdFileDownload: 'مشاركة: تنزيل الملف',
  cmdFileImport: 'ملف: استيراد مشروع…',
  cmdFileCloseEditor: 'ملف: إغلاق المحرّر',
  cmdEditFind: 'تحرير: بحث',
  cmdSearchInFiles: 'بحث: بحث في الملفات',
  cmdViewToggleSideBar: 'عرض: إظهار/إخفاء الشريط الجانبي',
  cmdViewTogglePanel: 'عرض: إظهار/إخفاء اللوحة السفلية',
  cmdViewFocusExplorer: 'عرض: التركيز على المستكشف',
  cmdViewNextEditor: 'عرض: المحرّر التالي',
  cmdViewPrevEditor: 'عرض: المحرّر السابق',
  cmdViewBiggerText: 'عرض: تكبير الخط',
  cmdViewSmallerText: 'عرض: تصغير الخط',
  cmdViewZoomIn: 'عرض: تكبير الواجهة',
  cmdViewZoomOut: 'عرض: تصغير الواجهة',
  cmdViewResetZoom: 'عرض: إعادة ضبط حجم الواجهة',
  cmdViewPalette: 'عرض: لوحة الأوامر…',
  cmdRunFile: 'تشغيل: تشغيل الملف',
  cmdRunStop: 'تشغيل: إيقاف',

  // ---- debugger ----
  debugTitle: 'التشغيل والتصحيح',
  debugStart: 'بدء التصحيح',
  debugStartWhat: (file) => `تصحيح ${iso(file)}`,
  debugRunNoDebug: 'تشغيل بدون تصحيح',
  debugContinue: 'متابعة',
  debugPause: 'إيقاف مؤقت',
  debugStepOver: 'تخطٍّ',
  debugStepInto: 'دخول',
  debugStepOut: 'خروج',
  debugRestart: 'إعادة التشغيل',
  debugStop: 'إيقاف',
  debugToggleBreakpoint: 'تبديل نقطة التوقف',
  debugRemoveAllBreakpoints: 'إزالة كل نقاط التوقف',
  debugEnableAll: 'تفعيل كل نقاط التوقف',
  debugDisableAll: 'تعطيل كل نقاط التوقف',
  debugRemoveBreakpoint: 'إزالة نقطة التوقف',
  debugBreakpointEnabled: (file, line) => `نقطة التوقف ${iso(`${file}:${line}`)} مفعّلة`,
  debugVariables: 'المتغيرات',
  debugWatch: 'المراقبة',
  debugCallStack: 'مكدس الاستدعاءات',
  debugBreakpoints: 'نقاط التوقف',
  debugIdleHint: 'انقر يسار رقم السطر لوضع نقطة توقف. يتوقف البرنامج عندها لتتقدّم خطوة بخطوة وتفحص المتغيرات.',
  debugUnsupported: (file) => `لا يمكن تصحيح ${iso(file)} — صفحات الويب تعمل في المعاينة. صحّح ملف .py أو .java أو .cs أو .c أو .js أو .ts.`,
  debugNoEntry: 'افتح برنامجًا لتصحيحه.',
  debugNoBreakpoints: 'لا توجد نقاط توقف.',
  debugVarsWhenPaused: 'تظهر المتغيرات عندما يتوقف البرنامج.',
  debugStackWhenPaused: 'قيد التشغيل…',
  debugNoVariables: 'لا متغيرات',
  debugEmptyValue: 'فارغ',
  debugNoWatches: 'لا تعابير.',
  debugAddWatch: 'إضافة تعبير',
  debugRemoveWatch: 'إزالة التعبير',
  debugRemoveAllWatches: 'إزالة كل التعابير',
  debugWatchPlaceholder: 'تعبير للمراقبة',
  debugWatchUnavailable: 'غير متاح',
  debugRunning: 'قيد التشغيل',
  debugPaused: 'متوقف مؤقتًا',
  debugPausedBreakpoint: 'متوقف عند نقطة توقف',
  debugPausedStep: 'متوقف بعد خطوة',
  debugPausedEntry: 'متوقف عند البداية',
  debugPausedException: 'متوقف عند استثناء',
  a11yDebugToolbar: 'شريط أدوات التصحيح',
  a11yRunDebug: 'التشغيل والتصحيح',
  cmdDebugStart: 'تصحيح: بدء التصحيح',
  cmdDebugRunNoDebug: 'تصحيح: تشغيل بدون تصحيح',
  cmdDebugContinue: 'تصحيح: متابعة',
  cmdDebugPause: 'تصحيح: إيقاف مؤقت',
  cmdDebugStepOver: 'تصحيح: تخطٍّ',
  cmdDebugStepInto: 'تصحيح: دخول',
  cmdDebugStepOut: 'تصحيح: خروج',
  cmdDebugRestart: 'تصحيح: إعادة التشغيل',
  cmdDebugToggleBreakpoint: 'تصحيح: تبديل نقطة التوقف',
  cmdDebugRemoveAllBreakpoints: 'تصحيح: إزالة كل نقاط التوقف',
  cmdDebugView: 'عرض: التشغيل والتصحيح',
  cmdGoToFile: 'انتقال: الانتقال إلى ملف…',
  cmdGoToLine: 'انتقال: الانتقال إلى سطر/عمود…',
  cmdProjectsOpenRecent: 'المشاريع: فتح مشروع سابق…',
  cmdProjectsNew: 'المشاريع: مشروع جديد…',
  cmdProjectsRename: 'المشاريع: إعادة تسمية المشروع…',
  cmdProjectsExport: `مشاركة: المشروع كملف ${ZIP}`,
  cmdProjectsShareLink: 'مشاركة: المشروع كرابط…',
  cmdProjectsSharePdf: 'مشاركة: المشروع كملف PDF…',
  cmdProjectsEmpty: 'المشاريع: إفراغ المشروع…',
  cmdProjectsDelete: 'المشاريع: حذف المشروع…',
  cmdViewLanguage: 'عرض: تغيير لغة الواجهة',
  cmdViewIndentDisplay: 'عرض: تغيير حجم عرض المسافة البادئة',
  cmdGenerate: 'توليد…',

  // ---- Generate… (Alt+Insert) ----
  // Member names stay in their code form (toString()/__repr__) — a Java or C#
  // student reads the same identifier an Arabic-localised IDE shows.
  genMenuLabel: 'توليد',
  genConstructor: 'مُنشئ',
  genGetter: 'دالة جلب',
  genSetter: 'دالة تعيين',
  genGetterSetter: 'دالتا الجلب والتعيين',
  genToString: 'toString()',
  genEqualsHashCode: 'equals() و hashCode()',
  genPyRepr: '__repr__()',
  genPyEq: '__eq__()',
  genCsConstructor: 'مُنشئ',
  genCsProperties: 'خصائص تلقائية',
  genFieldsTitle: 'اختر الحقول',
  genFieldsIntro: (name) => `حقول ${iso(name)} المراد تضمينها.`,
  genSelectAll: 'تحديد الكل',
  genGenerate: 'توليد',

  // ---- التعاون المباشر (collab/) ----
  collabStart: 'بدء جلسة مباشرة',
  collabStop: 'إنهاء الجلسة المباشرة',
  collabLive: 'مباشر',
  collabStarted: 'الجلسة المباشرة مفعّلة، ورابط الدعوة في الحافظة.',
  collabStopped: 'انتهت الجلسة المباشرة.',
  collabStartFailed: 'تعذّر بدء الجلسة المباشرة.',
  collabJoined: (name: string) => `انضم ${name} إلى الجلسة.`,
  collabLeft: (name: string) => `غادر ${name} الجلسة.`,
  collabConnecting: 'جارٍ الاتصال…',
  collabNobodyYet: 'لا أحد هنا بعد — أبقِ هذا التبويب مفتوحًا، وسيظهر المشروع عند اتصال المضيف.',
  collabTooLarge: 'هذا المشروع أكبر من حد المزامنة عبر الإنترنت — تبقى التعديلات على هذا الجهاز ومع المتصلين مباشرة.',
  collabAuthFailed: 'تعذّر تسجيل الدخول للمزامنة — لا يجري نسخ التغييرات احتياطيًا إلى الخادم.',
  collabOutOfSpace: 'مساحة التخزين عبر الإنترنت ممتلئة — لا يجري نسخ التغييرات احتياطيًا. حرّر مساحة أو رقِّ الخطة للاستئناف.',
  cloudOutOfSpace: 'مساحة التخزين السحابية ممتلئة — تعذّر نسخ بعض المشاريع احتياطيًا. حرّر مساحة أو رقِّ الخطة.',
  collabRoomName: 'جلسة مشتركة',
  a11yCollab: 'التعاون',
  collabViewOnly: 'عرض فقط',
  collabViewOnlyHint: 'شارك معك مالكُ الجلسة بصلاحية العرض فقط — التحرير معطّل.',

  // ---- الحسابات ----
  menuSignIn: 'تسجيل الدخول…',
  menuAccount: 'الحساب',
  authSignInTitle: 'تسجيل الدخول',
  authSignUpTitle: 'إنشاء حساب',
  authAccountTitle: 'حسابك',
  authIntro: 'سجّل الدخول لرفع حدود المزامنة ومشاركة عملك عبر أجهزتك.',
  authEmailLabel: 'البريد الإلكتروني',
  authPasswordLabel: 'كلمة المرور',
  authPasswordHint: '٨ أحرف على الأقل.',
  authEmailInvalid: 'أدخل بريدًا إلكترونيًا صحيحًا.',
  authPasswordWeak: 'استخدم ٨ أحرف على الأقل.',
  authPasswordRequired: 'أدخل كلمة المرور.',
  authSignInAction: 'دخول',
  authSignUpAction: 'إنشاء الحساب',
  authWorking: 'جارٍ التنفيذ…',
  authSwitchToSignUp: 'جديد هنا؟ أنشئ حسابًا',
  authSwitchToSignIn: 'لديك حساب؟ سجّل الدخول',
  authErrorTaken: 'هذا البريد مسجّل من قبل — سجّل الدخول بدلًا من ذلك.',
  authErrorInvalid: 'البريد أو كلمة المرور غير صحيحة.',
  authErrorNetwork: 'تعذّر الوصول إلى الخادم. تحقّق من اتصالك وحاول مجددًا.',
  authSignedIn: 'تم تسجيل الدخول.',
  authSignedUp: 'أُنشئ الحساب — أنت الآن مسجّل الدخول.',
  authSignedOut: 'تم تسجيل الخروج.',
  authClaimed: (n: number) => (n === 1 ? 'نُقل مشروع واحد إلى حسابك.' : `نُقلت ${n} مشاريع إلى حسابك.`),
  authAddProjectsTitle: 'إضافة مشاريعك إلى هذا الحساب؟',
  authAddProjectsBody: (email: string) => `احفظ مشاريعك في ${iso(email)} لتتزامن عبر أجهزتك. وتبقى على هذا الجهاز في الحالتين.`,
  authAddProjectsConfirm: 'إضافة الكل',
  authAddProjectsDismiss: 'ليس الآن',
  authSignedInAs: 'مسجّل الدخول باسم',
  deleteAccount: 'حذف حساب ورشة',
  accountDeletionDetails: 'سيُحذف حسابك ومشاريعك السحابية وصلاحيات المشاركة نهائيًا، وسيتم تسجيل خروجك من جميع الأجهزة. تبقى الملفات المحفوظة على أجهزتك والنسخ التي صدّرتها. أدخل كلمة المرور للتأكيد.',
  accountDeleted: 'حُذف حسابك في ورشة.',
  privacyPolicy: 'سياسة الخصوصية',
  authStorageError: 'تعذّر حفظ جلسة الدخول بأمان. افتح قفل جهازك وحاول مجددًا.',
  authSignOut: 'تسجيل الخروج',
  authUsageTitle: 'الاستخدام',
  authUsageDocs: 'المشاريع',
  authUsageStorage: 'التخزين',

  // ---- مربّع المشاركة ----
  menuShareRoom: 'رابط الجلسة المباشرة…',
  shareTitle: 'شارك هذه الجلسة',
  shareIntro: 'اختر من يمكنه فتح رابط الدعوة.',
  shareLinkAccessLabel: 'صلاحية الرابط',
  shareLinkEditor: 'أي شخص لديه الرابط يمكنه التحرير',
  shareLinkEditorDesc: 'ينضمّ ويحرّر المشروع معك.',
  shareLinkViewer: 'أي شخص لديه الرابط يمكنه العرض',
  shareLinkViewerDesc: 'يتابع معك دون إجراء تغييرات.',
  shareLinkOff: 'إيقاف الرابط',
  shareLinkOffDesc: 'لا يمكن لأحد جديد الانضمام عبر الرابط.',
  shareCopyLink: 'نسخ الرابط',
  shareLinkCopied: 'نُسخ رابط الدعوة إلى الحافظة.',
  shareUpdated: 'حُدّثت صلاحية الرابط.',
  shareUpdateFailed: 'تعذّر تحديث صلاحية الرابط.',
  shareGuestNote: 'انسخ الرابط لدعوة الآخرين. مالك الجلسة وحده يمكنه تغيير من ينضمّ.',
  shareEmailTitle: 'دعوة أشخاص بالبريد الإلكتروني',
  shareComingSoon: 'قريبًا',
  shareEmailNote: 'المشاركة الفردية لكل شخص ستصل في تحديث لاحق.',

  // ---- tutorials (components/TutorialsPage.tsx, src/tutorials/) ----
  tutorialsTitle: 'الدروس',
  tutorialsSubtitle: 'شروحات قصيرة مصوّرة لكل ما يمكنك فعله في ورشة.',
  tutorialsSearchPlaceholder: 'ابحث في الدروس',
  tutorialsNoMatches: (q) => `لا توجد دروس تطابق «${q}».`,
  tutorialsSteps: (n) => (n === 1 ? 'خطوة واحدة' : n === 2 ? 'خطوتان' : n <= 10 ? `${n} خطوات` : `${n} خطوة`),
  tutorialsBackToAll: 'كل الدروس',
  tutorialsStepOf: (n, total) => `الخطوة ${n} من ${total}`,
  tutorialsPrev: 'السابق',
  tutorialsNext: 'التالي',
  tutorialsFinish: 'إنهاء',
  tutorialsOpen: 'افتح',
  a11yTutorials: 'الدروس',
  a11yTutorialImage: 'لقطة شاشة لهذه الخطوة',

  // Starter names and blurbs, by Template id — see en.ts's note on why this
  // record lives only here. Missing ids fall back to the template's English
  // fields rather than disappearing.
  //
  // Name says what the starter IS; blurb says what's inside, teacher-voice,
  // not a feature list — the level heading above already covers that.
  //
  // Keep each language's own term for a concept it names differently: Java/C#
  // say `methods`, Python/C say functions/«الدوالّ» — the student meets it
  // spelled that way in the file the card opens.
  // ---- notebooks (.ipynb) ----
  nbAddCode: 'كود',
  nbAddText: 'نص',
  nbAddCodeCell: 'أضف خلية كود',
  nbAddTextCell: 'أضف خلية نص',
  nbRunAll: 'شغّل الكل',
  nbInterrupt: 'أوقف',
  nbRestart: 'أعد التشغيل',
  nbRestartRunAll: 'أعد التشغيل وشغّل الكل',
  nbClearOutputs: 'امسح كل النتائج',
  nbDownload: `نزّل ${iso('.ipynb')}`,
  nbMore: 'إجراءات أخرى للدفتر',
  nbToolbar: 'الدفتر',
  nbRunCell: 'شغّل الخلية',
  nbStopCell: 'أوقف الخلية',
  nbDebugCell: 'تتبّع الخلية بالمصحّح',
  nbFormatCell: 'نسّق الخلية',
  debugNotebookHint: 'انقر الهامش يسار سطر في خلية (أو اضغط F9 عليه) لتضع نقطة توقف، ثم «التشغيل والتصحيح»: تعمل خلية الكود المحددة (أو أول خلية) تحت المصحّح وتتوقف هناك لتتبعها خطوة بخطوة وترى قيم المتغيّرات.',
  nbDebugBusy: 'هناك جلسة تصحيح أخرى متوقفة. أوقفها (Shift+F5) قبل تصحيح هذه الخلية.',
  nbOutputActions: 'إجراءات النتيجة',
  nbShowLineNumbers: 'أظهر أرقام الأسطر',
  nbHideLineNumbers: 'أخفِ أرقام الأسطر',
  nbRunAbove: 'شغّل الخلايا التي فوقها',
  nbRunBelow: 'شغّل هذه الخلية وما تحتها',
  nbMoveUp: 'انقل الخلية لأعلى',
  nbMoveDown: 'انقل الخلية لأسفل',
  nbDuplicate: 'كرّر الخلية',
  nbDelete: 'احذف الخلية',
  nbCellActions: 'إجراءات الخلية',
  nbToCode: 'حوّلها إلى كود',
  nbToText: 'حوّلها إلى نص',
  nbEditText: 'عدّل النص',
  nbDoneEditing: 'تم',
  nbClearOutput: 'امسح النتيجة',
  nbHideOutput: 'أخفِ النتيجة',
  nbShowOutput: 'أظهر النتيجة',
  nbExpandOutput: 'وسّع النتيجة',
  nbCollapseOutput: 'قلّص النتيجة',
  nbOutputsHidden: (n) => `${arCount(n, 'نتيجة واحدة مخفية', 'نتيجتان مخفيتان', 'نتائج مخفية', 'نتيجة مخفية')}`,
  nbEmptyText: 'خلية نص فارغة. انقر مرتين أو اضغط Enter لتكتب هنا.',
  nbEmptyTextTouch: 'خلية نص فارغة. اضغط «عدّل» لتكتب هنا.',
  nbCodePlaceholder: 'اكتب الكود، ثم اضغط Shift+Enter لتشغيله',
  nbCodePlaceholderTouch: 'اكتب الكود، ثم اضغط ▶ لتشغيله',
  nbTextPlaceholder: 'اكتب نصًا — Markdown و$رياضيات$. اضغط Shift+Enter لعرضه',
  nbTextPlaceholderTouch: 'اكتب نصًا — Markdown و$رياضيات$',
  nbStoppedAtError: (n) => `توقّف التشغيل عند خطأ. ${arCount(n, 'خلية واحدة', 'خليتان', 'خلايا', 'خليةً')} تحتها لم تعمل، ونتائجها من تشغيل سابق.`,
  nbNotRun: 'لم تعمل في التشغيل الأخير — هذه النتيجة من تشغيل سابق',
  nbRestartConfirmTitle: 'إعادة تشغيل بايثون؟',
  nbRestartConfirmBody: 'ستُمسح كل المتغيّرات والمكتبات المستوردة والملفات المحمّلة في هذا الدفتر. يبقى الكود والنتائج.',
  nbShowCode: 'أظهر الكود',
  nbHideCode: 'أخفِ الكود',
  nbCellLabel: (n, kind) => `${kind === 'code' ? 'خلية كود' : 'خلية نص'} ${iso(n)}`,
  nbCellQueued: 'تنتظر دورها',
  nbCellRunning: 'تعمل الآن',
  nbCellError: 'توقّفت بخطأ',
  nbCellInterrupted: 'أوقفتها',
  nbCellRanIn: (s) => `اشتغلت في ${iso(s)}`,
  nbKernelOff: 'لم يبدأ Python بعد',
  nbKernelStarting: 'يبدأ Python…',
  nbKernelIdle: 'Python جاهز',
  nbKernelBusy: 'يعمل',
  nbKernelInterrupting: 'يتوقّف…',
  nbKernelShortOff: 'متوقّف',
  nbKernelShortStarting: 'يبدأ',
  nbKernelShortIdle: 'جاهز',
  nbKernelShortBusy: 'مشغول',
  nbKernelShortInterrupting: 'يتوقّف',
  nbRestarted: 'أُعيد التشغيل. مُسحت المتغيّرات — شغّل الخلايا من جديد لتعود.',
  nbForcedRestart: 'لم يتوقّف Python عند الإيقاف، فأُعيد تشغيله. مُسحت المتغيّرات.',
  nbLost: 'أُعيد تشغيل Python، فضاعت متغيّرات التشغيلات السابقة. شغّل الخلايا التي فوق من جديد.',
  nbEmptyTitle: 'لا خلايا في هذا الدفتر بعد',
  nbEmptyHint: 'أضف خلية كود لتشغّل Python، أو خلية نص لملاحظاتك.',
  nbUnreadableTitle: 'هذا الملف ليس دفترًا يمكن فتحه',
  nbUnreadableHint: `الملف ليس ${iso('.ipynb')} سليمًا. يمكنك فتحه كنص وإصلاحه.`,
  nbOpenAsText: 'افتحه كنص',
  nbBackToNotebook: 'عد إلى الدفتر',
  nbWidgets: 'العناصر التفاعلية (widgets) غير مدعومة في ورشة بعد. نعرض النسخة النصية.',
  nbInputLabel: 'إدخال الخلية',
  nbOutputLabel: 'نتيجة الخلية',
  pickerFiles: 'ملفات Python',
  pickerNotebooks: 'دفاتر',
  menuNewNotebook: 'دفتر جديد',
  cmdFileNewNotebook: 'ملف: دفتر جديد',

  templates: {
    'python-nb-empty': {
      name: 'دفتر فارغ',
      blurb: 'خلية كود واحدة فارغة. شغّل Python خلية بعد خلية، مثل Colab.',
    },
    'python-nb-basics': {
      name: 'دفتر أساسيات Python',
      blurb: 'متغيّرات وقوائم وحلقات ودوالّ، كل منها في خلية تشغّلها وحدها.',
    },
    'python-nb-pandas': {
      name: 'البيانات مع pandas',
      blurb: `اقرأ ملف ${iso('CSV')} في DataFrame، ثم رشّحه ورتّبه وجمّعه.`,
    },
    'python-nb-plotting': {
      name: 'الرسوم مع matplotlib',
      blurb: 'رسوم خطية وأعمدة وأكثر من خط، تظهر تحت الخلية مباشرة.',
    },
    // The `empty` skeletons lead the picker: no lesson in them, so the blurb only
    // has to name the one file and say what is (not) inside it.
    'python-empty': {
      name: `مشروع ${iso('Python')} فارغ`,
      blurb: `ملف ${iso('main.py')} فارغ تمامًا — ابدأ من الصفر.`,
    },
    'java-empty': {
      name: `مشروع ${iso('Java')} فارغ`,
      blurb: `ملف ${iso('Main.java')} فيه ${iso('main()')} فارغة — بلا ${iso('imports')} ولا ${iso('packages')}.`,
    },
    'web-empty': {
      name: 'صفحة ويب فارغة',
      blurb: `مستند ${iso('HTML')} فارغ، جاهز للمعاينة.`,
    },
    'csharp-empty': {
      name: `مشروع ${CSHARP} فارغ`,
      blurb: `ملف ${iso('Program.cs')} فيه ${iso('Main()')} فارغة — أصغر برنامج console ممكن.`,
    },
    'c-empty': {
      name: `مشروع ${iso('C')} فارغ`,
      blurb: `ملف ${iso('main.c')} فيه ${iso('main()')} فارغة و${iso('stdio.h')} مضمَّن.`,
    },
    'python-basics': {
      name: 'أساسيات Python',
      blurb: `طباعة ومتغيّرات وحلقة و${iso('input()')} — ملف واحد لا غير.`,
    },
    'python-functions': {
      name: 'الدوالّ في Python',
      blurb: 'عرّف دوالّ، ومرّ على قائمة، وقرّر لكل قيمة على حدة.',
    },
    'java-basics': {
      name: 'أساسيات Java',
      blurb: 'طباعة ومتغيّرات لها أنواع وحلقة و Scanner، في class واحد بلا packages.',
    },
    'java-methods': {
      name: 'methods في Java',
      blurb: 'اكتب static methods، واحسب متوسّط مصفوفة، وقرّر لكل قيمة.',
    },
    'java-oop': {
      name: 'بداية OOP في Java',
      blurb: 'classes موزّعة على packages، ووراثة، و Scanner يقرأ ما تكتبه.',
    },
    python: {
      name: 'بداية OOP في Python',
      blurb: `وحدة أشكال فيها classes، وحلقة تمرّ على الكائنات، و${iso('input()')}.`,
    },
    'web-page': {
      name: 'صفحة ويب',
      blurb: 'HTML للبنية، و CSS للشكل، ومعاينة حيّة بجانبهما.',
    },
    'web-js': {
      name: 'أساسيات JavaScript',
      blurb: 'JavaScript وحده: حلقة ودالّة ومخرجات في وحدة التحكم.',
    },
    'web-interactive': {
      name: 'صفحة تفاعلية',
      blurb: 'زر يستجيب للضغط — HTML و CSS و JavaScript معًا.',
    },
    'web-ts': {
      name: 'أساسيات TypeScript',
      blurb: 'أنواع و interface ودالّة لها نوع، والمخرجات في وحدة التحكم.',
    },
    'web-ts-modules': {
      name: 'modules في TypeScript',
      blurb: 'قسّم برنامجك على عدّة ملفات بـ import و export.',
    },
    'web-tailwind': {
      name: 'بطاقة Tailwind',
      blurb: 'بطاقة مصمّمة بأدوات Tailwind، تعمل من جهازك بلا أي خطوة بناء.',
    },
    'web-modules': {
      name: 'modules داخل صفحة',
      blurb: 'صفحة تستورد TypeScript عبر module script، تُحزَم وتُعرض أمامك مباشرة.',
    },
    'web-react': {
      name: 'عدّاد React',
      blurb: 'مكوّن React له state، مكتوب بـ TSX ويُحزَم على جهازك.',
    },
    'web-svelte': {
      name: 'عدّاد Svelte',
      blurb: 'مكوّن Svelte فيه runes وتنسيقات خاصة به، يُترجَم على جهازك.',
    },
    'web-vue': {
      name: 'عدّاد Vue',
      blurb: 'مكوّن Vue في ملف واحد، فيه ref وتنسيقات خاصة به، يُترجَم على جهازك.',
    },
    'csharp-basics': {
      name: `أساسيات ${CSHARP}`,
      blurb: 'طباعة ومتغيّرات لها أنواع وحلقة و Console.ReadLine، في ملف واحد من أوّله إلى آخره.',
    },
    'csharp-methods': {
      name: `methods في ${CSHARP}`,
      blurb: 'اكتب static methods، واحسب متوسّط مصفوفة، وقرّر لكل قيمة.',
    },
    'csharp-starter': {
      name: `بداية OOP في ${CSHARP}`,
      blurb: 'class للأشكال في ملف مستقل، ووراثة، وحلقة على الكائنات، وإدخال منك.',
    },
    'c-basics': {
      name: 'أساسيات C',
      blurb: 'طباعة ومتغيّرات لها أنواع وحلقة و scanf، في ملف واحد من أوّله إلى آخره.',
    },
    'c-methods': {
      name: 'الدوالّ في C',
      blurb: 'اكتب دوالّ، واحسب متوسّط مصفوفة، وقرّر لكل قيمة.',
    },
    'c-starter': {
      name: 'بداية structs في C',
      blurb: `تعريف struct ودوالّه موزّعة بين ${H} و ${C}، مع حلقة وإدخال منك.`,
    },
  },
}
