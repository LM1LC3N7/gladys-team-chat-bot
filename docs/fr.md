# Bot de messagerie d’équipe pour Gladys (Webex)

Intégration non officielle, sans lien avec Cisco ni approuvée par Cisco. Webex et Cisco sont des marques
de Cisco Systems, Inc. ; le nom de cette intégration ne les utilise pas (conditions développeurs Webex,
section 4.3) et elle n’a pas de logo pour cette raison. **Jamais testée avec un vrai compte Webex** : elle
suit la documentation de l’API REST Webex, et ses tests tournent contre un faux serveur écrit d’après
cette documentation. Retours bienvenus sur le forum Gladys.

Un **bot Webex à vous** publie les messages de vos scènes dans les espaces que vous choisissez, et les
messages que Gladys vous adresse dans une conversation 1:1. **Envoi seul** : l’intégration ne lit rien
dans Webex ; un message écrit au bot n’arrive pas à Gladys.

## Ce qu’il faut

1. Un compte Webex (les comptes gratuits conviennent).
2. Un **bot** : sur [developer.webex.com](https://developer.webex.com/my-apps/new/bot), connectez-vous,
   puis **My Webex Apps** > **Create a Bot** : un nom, un identifiant (son adresse finit par
   `@webex.bot`), une icône. Gratuit, créé tout de suite.
3. Copiez le **Bot Access Token** affiché alors (il n’est affiché qu’une fois ; **Regenerate Access
   Token** sur la page du bot en crée un nouveau et l’ancien cesse de marcher).

Le jeton est un **secret** : quiconque l’a publie au nom de votre bot. Il est gardé par Gladys dans sa
base, jamais réaffiché, envoyé seulement à Webex. L’intégration ne l’écrit ni dans ses journaux, ni dans
son statut, ni dans `/data`.

## Configuration

1. Collez le jeton dans **Jeton du bot**, enregistrez.
2. Dans Webex, ajoutez le bot à chaque espace où il doit publier (ajouter des personnes > son adresse
   `@webex.bot`).
3. Cliquez sur **Lister les espaces du bot** : la liste des espaces où se trouve le bot (25 au plus, les
   plus récents d’abord) s’affiche avec leur identifiant. Copiez un identifiant dans **Espace 1 :
   identifiant** (et 2, 3 si vous voulez), donnez-lui un nom pour vous, enregistrez.
4. Cliquez sur **Tester le bot** : il vérifie le jeton auprès de Webex (et que c’est bien le jeton d’un
   bot, pas d’une personne) et publie un message de test dans chaque espace renseigné.

Chaque utilisateur de Gladys qui veut recevoir les messages qui lui sont adressés met son **adresse
e-mail Webex** dans **Mon compte** : le bot lui envoie un message 1:1 (Webex crée la conversation au
premier message).

## Ce qui est publié

- L’action de scène **Envoyer dans un espace Webex** : un espace (1, 2 ou 3 de la configuration, nulle
  part ailleurs), un texte en Markdown et un titre facultatif (une première ligne en gras). Sa sortie
  `status` vaut `accepted` (Webex l’a accepté) ou `unconfirmed` (le message est parti mais Webex n’a pas
  répondu à temps, ou a répondu par une erreur comme 429 ou 5xx : il est peut-être publié, peut-être
  pas). Quand rien n’a été publié (plafond atteint, pause, espace ou jeton refusé, réseau coupé…),
  l’action échoue avec la raison dans le journal de la scène, et la scène continue.
- L’action de scène **Envoyer un message** et les messages système de Gladys (quand l’administrateur les
  laisse aller vers ce canal ou vers tous les canaux) : un message 1:1 à l’adresse de l’utilisateur.

Les textes sont coupés à 4096 caractères, et le message entier à 7000 octets (Webex refuse au-delà de
7439). Les mentions sont neutralisées : `<@all>` et les semblables sont publiés comme du texte et ne
notifient personne (un espace de largeur nulle est inséré après le `<`), et les étoiles d’un titre sont
échappées. Le reste du Markdown part tel quel : les **liens et les images** (`![](url)`) sont laissés à
Webex, qui les affiche ; un texte alimenté par un capteur ou un autre module ne doit pas être cru
aveuglément. Les images (scène « Envoyer une image de caméra ») ne sont pas publiées dans cette version : le
texte d’un tel message l’est.

## Limites et sécurité

- **Messages par 24 heures** (configuration, 50 par défaut, de 1 à 500) : tous les messages de
  l’intégration ensemble (espaces, messages personnels, messages de test), comptés sur les dernières
  24 heures. Le compte est **écrit dans `/data` avant** le départ de chaque message ; au-delà du plafond
  un message n’est pas envoyé et la raison donne l’attente. Lire l’identité du bot ou ses espaces ne
  compte pas.
- **`/data` illisible, lent (plus de 1 s) ou en échec d’écriture** : **2 messages par 24 h** au plus
  partent dans cet état (comptés en mémoire), puis plus rien tant que `/data` ne marche pas. Le statut le
  dit. Ce budget **repart à 2 à chaque redémarrage** de l’intégration (la mémoire est vide) : trois
  redémarrages dans la journée avec `/data` illisible peuvent laisser partir 6 messages.
- **Pas de second essai** : un message part une fois. Si Webex ne répond pas, ou répond 429, 423, 5xx ou
  un code que sa documentation ne décrit pas comme « non traité », il est peut-être publié : il est
  compté, la cible est mise en pause (ci-dessous) et il n’est jamais renvoyé (pas de doublon).
- Une requête à la fois, deux départs **à 500 ms d’écart au moins**.
- **Pauses, par cible** (espace ou personne) : après un 429 ou un 423 la cible attend le délai
  `Retry-After` ; sans lui, après un 5xx, une réponse inattendue ou **un message resté sans réponse**
  (délai dépassé, connexion coupée après le départ du corps), 60 s doublées jusqu’à 1 h ;
  toujours entre 60 s et 6 h, gardées au redémarrage, revenues à 60 s après un succès. Une cible en
  difficulté ne met pas les autres en pause (le plafond et l’espacement restent communs).
- **403, 404** (bot retiré de l’espace, adresse inconnue) : la cible est refusée pendant **24 h** ; un
  nouvel identifiant d’espace est essayé tout de suite, et un clic sur **Tester le bot** laisse chaque
  cible refusée réessayer à son prochain message. **400** ne refuse que ce message.
- **401** sur un message ou sur **Tester le bot** : le jeton est refusé, et plus rien n’est envoyé avec
  lui. Un **nouveau jeton** enregistré dans la configuration est essayé tout de suite ; un **Tester le
  bot** réussi le débloque aussi. Un 401 ou 403 en listant les espaces, un 403 sur l’identité, ou une
  réponse illisible valent « non lu », jamais un refus du jeton.
- **Jeton d’une personne** : avant le premier message (et à chaque nouveau jeton) l’intégration lit
  l’identité du jeton (`GET /people/me`, hors plafond). Si ce n’est pas celui d’un bot, rien n’est envoyé
  avec lui (les messages seraient publiés au nom d’une personne), le statut le dit, et un nouveau jeton
  est essayé tout de suite ; **Tester le bot** le dit aussi. Une identité illisible ne bloque pas.
- Les boutons qui lisent Webex tournent une fois toutes les 5 s au plus.
- Gladys attend la réponse à un message 5 s : l’intégration abandonne à 3,5 s.

## Statut

L’écran de configuration affiche **Prêt** (nombre d’espaces renseignés, le plafond), avec des notes pour
un espace inutilisable, refusé ou en pause, des adresses personnelles refusées, et `/data` pas encore
lisible ; ou un jeton absent, mal formé ou refusé par Webex.

## Confidentialité

Cette intégration n’a pas de serveur à elle et son auteur ne reçoit rien. Ce qu’elle fait de vos données :

- **Envoyé à Webex** (Cisco), seulement par l’API REST Webex (`webexapis.com`) : le jeton du bot, les
  textes des messages, les identifiants d’espace et les adresses e-mail des utilisateurs qui ont rempli
  « Mon compte ». Webex les traite selon sa propre déclaration de confidentialité.
- **Gardé dans Gladys** : le jeton, les identifiants et noms d’espace, les adresses e-mail, dans la base
  de Gladys (configuration et « Mon compte »).
- **Gardé dans `/data/state.json`** : les dates des messages des dernières 24 heures, le dernier plafond,
  une valeur aléatoire, et des empreintes salées de 2 caractères des espaces ou adresses refusés ou en
  pause (avec la date du refus ou de la fin de la pause) et d’un jeton refusé. Ni jeton, ni identifiant,
  ni adresse, ni texte. Une empreinte est partagée par environ une cible sur 256 : dans le cas rare où un
  autre espace ou une autre adresse reprend la marque d’une cible refusée après un redémarrage, il est
  retenu jusqu’aux 24 h ou jusqu’à un clic sur **Tester le bot**. Un identifiant d’espace changé pendant
  le fonctionnement ne reprend aucune marque. Un nouveau jeton est essayé tout de suite (après un
  redémarrage, sauf s’il a les deux empreintes du jeton refusé : environ 1 chance sur 65536).
- **Journaux** : ni jeton, ni adresse, ni identifiant ; les cibles y figurent comme « space 1 » ou par une
  courte référence qui change à chaque démarrage, avec le `trackingId` Webex d’une erreur (pour le
  support Webex).

Supprimer l’intégration supprime `/data` ; supprimez le bot sur developer.webex.com pour révoquer son
jeton.

## Questions

- **Puis-je envoyer des commandes à Gladys par le bot ?** Pas dans cette version : recevoir demande soit
  un webhook public (Gladys n’est pas joignable depuis Internet), soit de relire les conversations toutes
  les quelques secondes ; voir le TODO du projet.
- **Plus de trois espaces ?** Trois emplacements dans cette version.
- **Le bot peut-il publier là où il n’est pas membre ?** Non : Webex refuse (403 ou 404), l’espace est
  alors retenu 24 h.
