// What Claude asks the person before it makes an app. Each question has a few answers, and one of them is the default.
import { isLocal } from './client.mjs';

const questions = [
  {
    ask: 'Does the app need something from the internet?',
    answers: [
      ['No, keep it closed off', 'internet: []'],
      ['Yes, only from the services it needs', 'internet: the exact names, such as ["api.open-meteo.com"]'],
    ],
    note: 'Say in plain words which service you would use and what for, and name the address, so that the person knows what they allow. If the app cannot do its job without one, say so and suggest "Yes". If it needs none, the default is right.',
  },
  {
    ask: 'How big will the app be?',
    answers: [
      ['Small: lists, trackers, notes and simple pages', 'size: "small", 256 MB of memory'],
      ['Medium: many pictures or files, or a lot of data', 'size: "medium", 512 MB'],
      ['Large: heavy work, such as editing pictures', 'size: "large", 1 GB'],
    ],
  },
  {
    ask: 'How often should Appyard back up what is entered in the app?',
    answers: [
      ['Every day, kept for a month', 'backups: "daily"'],
      ['Every hour, for things you cannot afford to lose', 'backups: "hourly", the last two days by the hour and then one a day for a month'],
      ['Every week, kept for three months', 'backups: "weekly"'],
    ],
    note: 'Whatever they choose, Appyard also makes a backup before and after every change to the app.',
    onlyHere: true,
  },
  {
    ask: 'Should the app ask for a password?',
    answers: [
      ['No, it opens right away', 'password: false'],
      ['Yes', 'password: true'],
    ],
    note: 'The person chooses the password in the browser, when they open the app for the first time. Never ask for it in the chat. Without a password, everyone who uses this computer can open the app.',
  },
];

export const setupQuestions = () => {
  const asked = questions.filter((question) => isLocal || !question.onlyHere);
  return [
    `Ask the person these ${asked.length} questions now, before you write the app, and wait for the answers. Then pass them to create_app as settings.`,
    '- If you have a tool that shows questions with answers to click, use it. If it takes fewer questions at a time, ask the rest right after. Otherwise put them in one short message, numbered, with a letter for each answer.',
    '- Keep "(default)" behind the default answer, and say that they can just answer "defaults" to take all of them.',
    '- Use the person\'s language and plain words. Leave out the values in brackets, which are for you.',
    '- Skip a question that they already answered. If they said to just make it, take the defaults without asking and tell them so. But never allow an internet address that they did not agree to.',
    ...asked.map(({ ask, answers, note }, index) => [
      `\n${index + 1}. ${ask}`,
      ...answers.map(([label, value], n) => `   ${'abc'[n]}) ${label}${n ? '' : ' (default)'} [${value}]`),
      ...(note ? [`   For you: ${note}`] : []),
    ].join('\n')),
  ].join('\n');
};

/** The settings of an app in one line. */
export function describe({ internet, size, backups, password }) {
  return [
    internet.length ? `internet only to ${internet.join(', ')}` : 'no internet',
    `size ${size}`,
    ...(isLocal ? [`${backups} backups`] : []),
    password ? 'asks for a password' : 'no password',
  ].join('; ');
}
