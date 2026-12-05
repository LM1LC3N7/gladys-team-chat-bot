// -----------------------------------------------------------------------------
// The texts shown to the user: connection status, buttons, errors of the
// scene action and of the messages. Never the token, never a message text,
// never an e-mail address.
// -----------------------------------------------------------------------------

export const duration = (ms) => {
  const s = Math.max(1, Math.ceil(ms / 1000));
  if (s < 90) {
    return { en: `${s} s`, fr: `${s} s` };
  }
  const min = Math.ceil(s / 60);
  if (min < 120) {
    return { en: `${min} min`, fr: `${min} min` };
  }
  const h = Math.round((min / 60) * 10) / 10;
  return { en: `${h} h`, fr: `${String(h).replace('.', ',')} h` };
};

/** Why the token is not used (reasons of parseToken). */
export const TOKEN_REASONS = {
  empty: { en: 'no bot token', fr: 'pas de jeton de bot' },
  invalid: {
    en: 'the bot token has characters a Webex token does not have (copy it again from the bot page)',
    fr: 'le jeton de bot contient des caractères qu’un jeton Webex n’a pas (recopiez-le depuis la page du bot)',
  },
};

/** Why a space id is not used (reasons of parseRoomId). */
export const ROOM_REASONS = {
  empty: { en: 'no space id', fr: 'pas d’identifiant d’espace' },
  invalid: {
    en: 'the space id is not a Webex id (use "List the bot\'s spaces" and copy the id)',
    fr: 'l’identifiant d’espace n’est pas un identifiant Webex (utilisez « Lister les espaces du bot » et copiez l’identifiant)',
  },
  not_room: {
    en: 'this id is not the one of a space (a person or a message?): use "List the bot\'s spaces"',
    fr: 'cet identifiant n’est pas celui d’un espace (une personne, un message ?) : utilisez « Lister les espaces du bot »',
  },
};

const TOKEN_LIFT = {
  en: 'create a new token on the bot page and save it in the configuration, or click "Test the bot" once fixed',
  fr: 'créez un nouveau jeton sur la page du bot et enregistrez-le dans la configuration, ou cliquez sur « Tester le bot » une fois réparé',
};

/** How a refused target can be used again, by kind. */
const LIFT = {
  space: {
    en: 'add the bot to the space again; it is tried again after 24 h or after a click on "Test the bot"',
    fr: 'rajoutez le bot dans l’espace ; il est réessayé après 24 h ou après un clic sur « Tester le bot »',
  },
  person: {
    en: 'check the e-mail in "My account"; it is tried again after 24 h or after a click on "Test the bot" in the Configuration',
    fr: 'vérifiez l’e-mail de « Mon compte » ; il est réessayé après 24 h ou après un clic sur « Tester le bot » dans la Configuration',
  },
};

/** One outcome of Sender.send, in both languages; `kind`: space or person. */
export function describe(outcome, cap, kind = 'space') {
  const lift = LIFT[kind];
  const { result, reason } = outcome;
  if (result === 'accepted') {
    return { en: 'Message posted by the bot.', fr: 'Message publié par le bot.' };
  }
  if (result === 'not_sent') {
    const wait = outcome.waitMs ? duration(outcome.waitMs) : undefined;
    const why = {
      token_refused: {
        en: `the bot token was refused by Webex; ${TOKEN_LIFT.en}`,
        fr: `le jeton du bot a été refusé par Webex ; ${TOKEN_LIFT.fr}`,
      },
      person_token: {
        en: 'this is the token of a person, not of a bot; create a bot and save its token',
        fr: 'c’est le jeton d’une personne, pas d’un bot ; créez un bot et enregistrez son jeton',
      },
      refused: {
        en: `Webex refused this target (bot not in the space, or unknown address); ${lift.en}`,
        fr: `Webex a refusé cette cible (bot absent de l’espace, ou adresse inconnue) ; ${lift.fr}`,
      },
      paused: {
        en: `Webex asked to slow down or failed for this target; it is used again in ${wait?.en}`,
        fr: `Webex a demandé de ralentir ou a échoué pour cette cible ; elle est réutilisée dans ${wait?.fr}`,
      },
      cap: {
        en: `cap of ${cap} messages per 24 hours reached; next possible in ${wait?.en}`,
        fr: `plafond de ${cap} messages par 24 heures atteint ; prochain possible dans ${wait?.fr}`,
      },
      storage: {
        en: 'the count of the cap cannot be written to /data, and the 2 messages allowed per 24 h in that case are used',
        fr: 'le compte du plafond ne peut pas être écrit dans /data, et les 2 messages permis par 24 h dans ce cas sont utilisés',
      },
      busy: {
        en: 'too many messages at once, no time left to send this one',
        fr: 'trop de messages en même temps, plus le temps d’envoyer celui-ci',
      },
      stopped: { en: 'the integration is stopping', fr: 'l’intégration s’arrête' },
    }[reason] ?? {
      en: `Webex could not be reached (${reason})`,
      fr: `Webex injoignable (${reason})`,
    };
    return { en: `Nothing sent: ${why.en}.`, fr: `Rien envoyé : ${why.fr}.` };
  }
  if (result === 'unconfirmed') {
    const pause = duration(outcome.pauseMs);
    if (outcome.status === undefined) {
      return {
        en: `Sent, without an answer from Webex in time (${reason}); it may still be posted. Not sent again; this target is used again in ${pause.en}.`,
        fr: `Envoyé, sans réponse de Webex à temps (${reason}) ; il est peut-être publié. Pas renvoyé ; cette cible est réutilisée dans ${pause.fr}.`,
      };
    }
    const what =
      reason === 'throttled'
        ? { en: 'Webex asks to slow down', fr: 'Webex demande de ralentir' }
        : { en: 'Webex answered with an error', fr: 'Webex a répondu par une erreur' };
    return {
      en: `${what.en} (HTTP ${outcome.status}); the message may or may not be posted. Not sent again; this target is used again in ${pause.en}.`,
      fr: `${what.fr} (HTTP ${outcome.status}) ; le message est peut-être publié, peut-être pas. Pas renvoyé ; cette cible est réutilisée dans ${pause.fr}.`,
    };
  }
  const status = outcome.status;
  if (reason === 'token_refused') {
    return {
      en: `Not posted: Webex refused the bot token (HTTP ${status}). Nothing is sent with it: ${TOKEN_LIFT.en}.`,
      fr: `Pas publié : Webex a refusé le jeton du bot (HTTP ${status}). Plus rien n’est envoyé avec lui : ${TOKEN_LIFT.fr}.`,
    };
  }
  if (reason === 'refused') {
    return {
      en: `Not posted: Webex refused this target (HTTP ${status}): bot not in the space, or unknown address. Not used for now: ${lift.en}.`,
      fr: `Pas publié : Webex a refusé cette cible (HTTP ${status}) : bot absent de l’espace, ou adresse inconnue. Plus utilisée pour l’instant : ${lift.fr}.`,
    };
  }
  return {
    en: `Not posted: Webex refused the message (HTTP ${status}).`,
    fr: `Pas publié : Webex a refusé le message (HTTP ${status}).`,
  };
}

const spaceLabel = (space) => ({
  en: `space ${space.number}${space.name ? ` (${space.name})` : ''}`,
  fr: `espace ${space.number}${space.name ? ` (${space.name})` : ''}`,
});

export const T = {
  spaceLabel,
  testText: {
    en: 'Test message from Gladys Assistant: this space receives the messages of your scenes.',
    fr: 'Message de test de Gladys Assistant : cet espace reçoit les messages de vos scènes.',
  },
  noConfig: {
    en: 'The configuration is not read from Gladys yet: nothing sent.',
    fr: 'La configuration n’est pas encore lue depuis Gladys : rien envoyé.',
  },
  tokenUnusable: (reason) => ({
    en: `Bot token not usable: ${TOKEN_REASONS[reason].en}. Nothing sent.`,
    fr: `Jeton de bot inutilisable : ${TOKEN_REASONS[reason].fr}. Rien envoyé.`,
  }),
  spaceUnusable: (space) => {
    const label = spaceLabel(space);
    const why = ROOM_REASONS[space.room.reason];
    return {
      en: `The ${label.en} is not usable: ${why.en}. Nothing sent.`,
      fr: `L’${label.fr} est inutilisable : ${why.fr}. Rien envoyé.`,
    };
  },
  statusToken: (reason) => ({
    en: `Bot token not usable: ${TOKEN_REASONS[reason].en}.`,
    fr: `Jeton de bot inutilisable : ${TOKEN_REASONS[reason].fr}.`,
  }),
  statusTokenRefused: {
    en: `Webex refused the bot token: ${TOKEN_LIFT.en}.`,
    fr: `Webex a refusé le jeton du bot : ${TOKEN_LIFT.fr}.`,
  },
  statusPersonToken: {
    en: 'The token is the one of a person, not of a bot: nothing is sent with it. Create a bot on developer.webex.com and save its token.',
    fr: 'Le jeton est celui d’une personne, pas d’un bot : rien n’est envoyé avec lui. Créez un bot sur developer.webex.com et enregistrez son jeton.',
  },
  ready: (cap, spaces, summary) => {
    const notes = { en: '', fr: '' };
    spaces.forEach((space, i) => {
      const label = spaceLabel(space);
      if (!space.room.ok && space.room.reason !== 'empty') {
        notes.en += ` The ${label.en} is not usable: ${ROOM_REASONS[space.room.reason].en}.`;
        notes.fr += ` L’${label.fr} est inutilisable : ${ROOM_REASONS[space.room.reason].fr}.`;
      }
      const held = summary.spaces[i];
      if (held?.refused) {
        notes.en += ` The ${label.en} was refused by Webex (bot removed?).`;
        notes.fr += ` L’${label.fr} a été refusé par Webex (bot retiré ?).`;
      } else if (held?.pausedMs > 0) {
        const d = duration(held.pausedMs);
        notes.en += ` The ${label.en} is paused at Webex's request for ${d.en}.`;
        notes.fr += ` L’${label.fr} est en pause à la demande de Webex pour ${d.fr}.`;
      }
    });
    if (summary.persons.refused > 0) {
      notes.en += ` ${summary.persons.refused} personal address(es) refused by Webex: nothing sent to them for 24 h.`;
      notes.fr += ` ${summary.persons.refused} adresse(s) personnelle(s) refusée(s) par Webex : rien ne leur est envoyé pendant 24 h.`;
    }
    if (summary.fallback) {
      notes.en +=
        ' /data is not readable yet: at most 2 messages per 24 h until it is (counted again from 0 at each restart).';
      notes.fr +=
        ' /data n’est pas encore lisible : 2 messages par 24 h au plus en attendant (compte remis à 0 à chaque redémarrage).';
    }
    const count = spaces.filter((s) => s.room.ok).length;
    return {
      en: `Ready (${count} space(s) set; at most ${cap} messages per 24 hours).${notes.en}`,
      fr: `Prêt (${count} espace(s) renseigné(s) ; ${cap} messages par 24 heures au plus).${notes.fr}`,
    };
  },
  configUnread: {
    en: 'Configuration not read from Gladys: retrying.',
    fr: 'Configuration non lue depuis Gladys : nouvel essai en cours.',
  },
  tooSoon: (ms) => {
    const d = duration(ms);
    return {
      en: `Webex was read a moment ago: try again in ${d.en}.`,
      fr: `Webex vient d’être lu : réessayez dans ${d.fr}.`,
    };
  },
  identityOk: (name) => ({
    en: `Token accepted by Webex: bot "${name}".`,
    fr: `Jeton accepté par Webex : bot « ${name} ».`,
  }),
  identityNotBot: (name) => ({
    en: `Token accepted by Webex, but it is the token of a person ("${name}"), not of a bot: messages would be posted in their name. Nothing is sent with it: create a bot and use its token.`,
    fr: `Jeton accepté par Webex, mais c’est le jeton d’une personne (« ${name} »), pas d’un bot : les messages seraient publiés en son nom. Rien n’est envoyé avec lui : créez un bot et utilisez son jeton.`,
  }),
  identityRefused: (status) => ({
    en: `Webex refused the bot token (HTTP ${status}): create a new token on the bot page and save it in the configuration. Nothing is sent with this one.`,
    fr: `Webex a refusé le jeton du bot (HTTP ${status}) : créez un nouveau jeton sur la page du bot et enregistrez-le dans la configuration. Plus rien n’est envoyé avec celui-ci.`,
  }),
  notRead: (what) => ({
    en: `Webex not read (${what}). Nothing changed; try again later.`,
    fr: `Webex non lu (${what}). Rien n’a changé ; réessayez plus tard.`,
  }),
  lifted: (n) => ({
    en: ` ${n} refused target(s) will be tried again at their next message.`,
    fr: ` ${n} cible(s) refusée(s) seront réessayées à leur prochain message.`,
  }),
  noSpaceSet: {
    en: ' No space set: no test message posted.',
    fr: ' Aucun espace renseigné : aucun message de test publié.',
  },
  spacesHeader: (shown, total) => ({
    en: `Spaces of the bot (${shown} of ${total}, most recent first; copy an id into the configuration):`,
    fr: `Espaces du bot (${shown} sur ${total}, les plus récents d’abord ; copiez un identifiant dans la configuration) :`,
  }),
  noSpaces: {
    en: 'The bot is in no space yet: add it to a space in Webex (by its e-mail address, ending in @webex.bot), then click again.',
    fr: 'Le bot n’est encore dans aucun espace : ajoutez-le à un espace dans Webex (par son adresse e-mail, en @webex.bot), puis recliquez.',
  },
  direct: { en: '1:1', fr: '1:1' },
};
