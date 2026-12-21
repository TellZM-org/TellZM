import type { AuthMessages } from "./messages.en";

/** Arabic has its own forms for one, two, three to ten, and more. */
function counted(n: number, one: string, two: string, few: string, many: string): string {
  if (n === 1) return one;
  if (n === 2) return two;
  return `${n} ${n >= 3 && n <= 10 ? few : many}`;
}

export const ar: AuthMessages = {
  signInTitle: "تسجيل الدخول",
  emailLabel: "عنوان البريد الإلكتروني",
  passwordLabel: "كلمة المرور",
  signInButton: "تسجيل الدخول",
  forgotLink: "نسيت كلمة المرور؟",
  secondFactorTitle: "تسجيل الدخول بخطوتين",
  appCodeLabel: "رمز من تطبيقك",
  recoveryCodeLabel: "رمز استرداد",
  recoveryLink: "استخدم رمز استرداد",
  totpLink: "استخدم رمز التطبيق",
  verifyButton: "متابعة",
  forgotTitle: "إعادة تعيين كلمة المرور",
  forgotBody: "أدخل عنوان بريدك الإلكتروني لتحصل على رابط لاختيار كلمة مرور جديدة.",
  forgotSubmit: "إرسال الرابط",
  forgotSuccess:
    "إذا كان هناك حساب بهذا العنوان فالرابط في طريقه إليك. لم تصلك رسالة بعد بضع دقائق؟ اطلب رابط إعادة التعيين من أحد مسؤولي شركتك، فليس كل تثبيت يرسل البريد.",
  resetTitle: "اختر كلمة مرور جديدة",
  newPasswordLabel: "كلمة المرور الجديدة",
  confirmPasswordLabel: "تأكيد كلمة المرور",
  resetSubmit: "تحديث كلمة المرور",
  resetSuccessNotice: "تم تحديث كلمة المرور. أُنهيت كل الجلسات، فسجّل الدخول من جديد.",
  resetLinkMissingBody: "هذا الرابط غير مكتمل. افتحه مرة أخرى من الرسالة أو اطلب رابطاً جديداً.",
  showPassword: "إظهار كلمة المرور",
  hidePassword: "إخفاء كلمة المرور",
  signUpTitle: "إنشاء حساب",
  signUpBody: "تحتاج دعوة من مسؤول مساحة العمل قبل الانضمام.",
  signUpLink: "العودة لتسجيل الدخول",
  backToSignIn: "العودة لتسجيل الدخول",
  fieldRequired: "هذا الحقل مطلوب.",
  fieldEmail: "أدخل عنوان بريد إلكتروني صالحاً.",
  fieldTooLong: "هذا طويل جداً.",
  passwordsDiffer: "كلمتا المرور يجب أن تتطابقا.",
  serverUnreachable: "تعذر الوصول إلى الخادم. تحقق من اتصالك وحاول مرة أخرى.",
  genericError: "حدث خطأ. حاول مرة أخرى.",
  invalidCredentials: "عنوان البريد الإلكتروني أو كلمة المرور غير صحيحة.",
  wrongCurrentPassword: "كلمة المرور غير صحيحة.",
  invalidCode: "الرمز غير صحيح أو مستخدم.",
  challengeExpired: "انتهت هذه الخطوة. ابدأ تسجيل الدخول من جديد.",
  linkInvalid: "انتهى هذا الرابط أو استُخدم. اطلب رابطاً جديداً.",
  passwordRejected: "كلمة المرور غير مقبولة.",
  passwordReasons: {
    too_short: "استخدم 12 حرفاً على الأقل.",
    too_long: "استخدم 128 حرفاً كحد أقصى.",
    common: "كلمة المرور شائعة جداً.",
    matches_email: "لا يمكن أن تطابق كلمة المرور بريدك.",
    matches_email_local: "لا يمكن أن تطابق الجزء قبل @ في بريدك.",
  },
  tooManyAttempts: "محاولات كثيرة.",
  busy: "الخادم مشغول.",
  tryLater: "حاول لاحقاً.",
  tryAgainIn: (seconds) => {
    const wait =
      seconds > 90
        ? counted(Math.ceil(seconds / 60), "دقيقة واحدة", "دقيقتين", "دقائق", "دقيقة")
        : counted(seconds, "ثانية واحدة", "ثانيتين", "ثوانٍ", "ثانية");
    return `حاول مرة أخرى بعد ${wait}.`;
  },
  wrongOrigin: "تعذر إكمال الطلب من هذه الصفحة.",
  unsupportedMedia: "تعذر إكمال الطلب.",
  inviteAccountExists: "هذا البريد الإلكتروني مرتبط بحساب.",
  inviteSignedInAsOther: "شخص آخر مسجّل الدخول في هذا المتصفح. سجّل الخروج ثم تابع بالعنوان المدعو.",
};
