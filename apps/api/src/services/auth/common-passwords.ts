/**
 * Refuses easy passwords of 12 characters and more (spec 081 T033); shorter ones are refused by
 * length. People reach 12 characters by adding digits or signs to a well-known word, so the check
 * takes those away and looks up what is left. A list of complete passwords would miss "Welcome2031!!".
 */
const COMMON_WORDS: ReadonlySet<string> = new Set(
  `password passwort motdepasse contrasena passphrase newpassword mypassword oldpassword thepassword
  qwerty qwertyuiop qwertz azerty asdf asdfgh asdfghjkl zxcvbn zxcvbnm qazwsx qazwsxedc qweasd qweasdzxc
  letmein welcome iloveyou loveyou trustno login admin administrator root user username guest test testing
  tester demo default changeme change secret master access system server service support manager office
  company business account database backup internet computer windows microsoft google facebook apple
  samsung android iphone amazon youtube linkedin instagram twitter tellzm
  monkey dragon sunshine princess football baseball basketball soccer hockey superman batman spiderman
  starwars pokemon minecraft shadow mustang ferrari porsche mercedes corvette yankees cowboys lakers
  liverpool chelsea arsenal barcelona realmadrid juventus flower butterfly rainbow unicorn dolphin
  tiger eagle falcon phoenix hunter killer ranger warrior champion winner freedom forever whatever
  nothing something hello helloworld goodbye chocolate cookie cheese banana orange strawberry coffee
  summer winter spring autumn january february march april may june july august september october
  november december monday tuesday wednesday thursday friday saturday sunday christmas birthday
  happybirthday family friends friendship mother father daughter brother sister beautiful angel
  michael jennifer jessica michelle daniel thomas robert william matthew joshua andrew anthony
  charlie george jordan ashley amanda nicole samantha elizabeth alexander christopher mohammed ahmed
  abc abcd abcdef abcdefgh abcabc`
    .split(/\s+/)
    .filter(Boolean),
);

const ROWS = [
  "abcdefghijklmnopqrstuvwxyz",
  "01234567890123456789",
  "qwertyuiop[]",
  "asdfghjkl;'",
  "zxcvbnm,./",
  "1qaz2wsx3edc4rfv5tgb6yhn7ujm",
];

const LOOK_ALIKES: Record<string, string> = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", $: "s", "!": "i" };

function coreOf(text: string): string {
  return text.replace(/^[^a-z]+|[^a-z]+$/g, "");
}

function isCommonWord(core: string): boolean {
  if (COMMON_WORDS.has(core)) return true;
  const plain = core.replace(/[0134579@$!]/g, (ch) => LOOK_ALIKES[ch] ?? ch).replace(/[^a-z]/g, "");
  return COMMON_WORDS.has(plain);
}

/** `password` is already in the form that is hashed (NFKC). */
export function isCommonPassword(password: string): boolean {
  const lower = password.toLowerCase();
  if (!/[^0-9\s.+/-]/.test(lower)) return true; // only digits: a date, a phone number, a sequence
  if (/^(.{1,6}?)\1+.{0,5}$/u.test(lower) && /^(.{1,6}?)\1{2,}/u.test(lower)) return true; // abcabcabc…
  for (const row of ROWS) {
    if (row.includes(lower) || [...row].reverse().join("").includes(lower)) return true;
  }
  const core = coreOf(lower);
  if (isCommonWord(core)) return true;
  // The same word twice: passwordpassword, welcome-welcome1.
  const half = /^([a-z]+)[^a-z]*\1$/.exec(core);
  return half?.[1] !== undefined && isCommonWord(half[1]);
}
