// What a browser says before the desktop's page is there. A text that page has too reads the same in both.

import { HEARD } from '../../ui/src/heard'
import { type Lang, type Plain, type Row, lang, teach, teachHeard } from '../../ui/src/lang'

const table = {
  'Subscribed': ['Con suscripción', 'Abonnement actif', '已订阅', 'Подписка активна'],
  'Payment failed': ['Pago fallido', 'Échec du paiement', '付款失败', 'Оплата не прошла'],
  'Free': ['Gratis', 'Gratuit', '免费', 'Бесплатно'],
  'Trial · {left}': ['Prueba · {left}', 'Essai · {left}', '试用 · {left}', 'Пробный период · {left}'],
  'Online': ['En línea', 'En ligne', '在线', 'В сети'],
  'Offline': ['Sin conexión', 'Hors ligne', '离线', 'Не в сети'],
  'Can’t connect': ['No se puede conectar', 'Connexion impossible', '无法连接', 'Нет подключения'],
  'Connecting…': ['Conectando…', 'Connexion…', '正在连接…', 'Подключение…'],
  '{name} is on, but Still couldn’t connect to it: {why}': ['{name} está encendido, pero Still no pudo conectarse: {why}', '{name} est allumé, mais Still n’a pas pu s’y connecter : {why}', '{name} 已开机，但 Still 无法连接到它：{why}', 'Компьютер {name} включён, но Still не удалось к нему подключиться: {why}'],
  '{name} is on. Connecting to it…': ['{name} está encendido. Conectando…', '{name} est allumé. Connexion en cours…', '{name} 已开机。正在连接…', 'Компьютер {name} включён. Подключение…'],
  'Your Still Cloud account: computers, plan and billing': ['Tu cuenta de Still Cloud: equipos, plan y facturación', 'Votre compte Still Cloud : ordinateurs, abonnement et facturation', '你的 Still Cloud 账户：电脑、套餐和账单', 'Ваш аккаунт Still Cloud: компьютеры, подписка и оплата'],
  'Try Again': ['Reintentar', 'Réessayer', '重试', 'Повторить'],
  'Continue': ['Continuar', 'Continuer', '继续', 'Продолжить'],
  'This computer is linked to Still Cloud. Its projects and sessions open there, for the account it is linked to.': ['Este equipo está vinculado a Still Cloud. Sus proyectos y sesiones se abren allí, para la cuenta a la que está vinculado.', 'Cet ordinateur est associé à Still Cloud. Ses projets et ses sessions s’y ouvrent, pour le compte auquel il est associé.', '此电脑已关联到 Still Cloud。其项目和会话可在那里打开，供所关联的账户使用。', 'Этот компьютер привязан к Still Cloud. Его проекты и сессии открываются там, в аккаунте, к которому он привязан.'],
  'Open Still Cloud': ['Abrir Still Cloud', 'Ouvrir Still Cloud', '打开 Still Cloud', 'Открыть Still Cloud'],
  'I have an invite link': ['Tengo un enlace de invitación', 'J’ai un lien d’invitation', '我有邀请链接', 'У меня есть ссылка-приглашение'],
  'Nobody has a login here yet. Someone who has joined this server from Still can set a password for themselves, under Settings › Account.': ['Aquí nadie tiene usuario todavía. Quien se haya unido a este servidor desde Still puede establecer su contraseña en Ajustes › Cuenta.', 'Personne n’a encore d’identifiant ici. Quelqu’un qui a rejoint ce serveur depuis Still peut se définir un mot de passe, dans Réglages › Compte.', '这里还没有人设置登录名。已从 Still 加入此服务器的人可在“设置 › 账户”中为自己设置密码。', 'Здесь пока ни у кого нет логина. Тот, кто уже присоединился к серверу из Still, может задать себе пароль в разделе «Настройки › Аккаунт».'],
  'Set up Still': ['Configurar Still', 'Configurer Still', '设置 Still', 'Настройка Still'],
  'Make the super admin of this server. It can add people and projects, and see everything.': ['Crea el superadministrador de este servidor. Puede añadir personas y proyectos, y verlo todo.', 'Créez le super administrateur de ce serveur. Il peut ajouter des personnes et des projets, et tout voir.', '创建此服务器的超级管理员。超级管理员可以添加用户和项目，并查看所有内容。', 'Создайте суперадминистратора этого сервера. Он может добавлять людей и проекты и видит всё.'],
  'Create Account': ['Crear cuenta', 'Créer le compte', '创建账户', 'Создать аккаунт'],
  'Your name': ['Tu nombre', 'Votre nom', '你的名字', 'Ваше имя'],
  'Login': ['Usuario', 'Identifiant', '登录名', 'Логин'],
  'Password': ['Contraseña', 'Mot de passe', '密码', 'Пароль'],
  'At least 8 characters': ['Al menos 8 caracteres', 'Au moins 8 caractères', '至少 8 个字符', 'Не меньше 8 символов'],
  'Password again': ['Repite la contraseña', 'Mot de passe, à nouveau', '再次输入密码', 'Пароль ещё раз'],
  'Sign in to your team’s projects.': ['Inicia sesión para ver los proyectos compartidos contigo.', 'Connectez-vous aux projets de votre équipe.', '登录以访问你团队的项目。', 'Войдите, чтобы открыть проекты команды.'],
  'Sign In': ['Iniciar sesión', 'Se connecter', '登录', 'Войти'],
  'Join with a link': ['Unirse con un enlace', 'Rejoindre avec un lien', '通过链接加入', 'Вход по ссылке'],
  'Paste the invite link you were given. It works once.': ['Pega el enlace de invitación que te dieron. Sirve una sola vez.', 'Collez le lien d’invitation que vous avez reçu. Il sert une seule fois.', '粘贴你收到的邀请链接。仅可使用一次。', 'Вставьте полученную ссылку-приглашение. Она действует один раз.'],
  'Join': ['Unirse', 'Rejoindre', '加入', 'Присоединиться'],
  'Invite link': ['Enlace de invitación', 'Lien d’invitation', '邀请链接', 'Ссылка-приглашение'],
  'Email': ['Correo', 'E-mail', '电子邮件', 'Эл. почта'],
  'For your commits': ['Para tus commits', 'Pour vos commits', '用于你的提交', 'Для ваших коммитов'],
  'Sign in with a login instead': ['Iniciar sesión con usuario y contraseña', 'Se connecter plutôt avec un identifiant', '改用登录名登录', 'Войти с логином'],
  'A different server answers here now.': ['Ahora responde aquí otro servidor.', 'C’est un autre serveur qui répond ici maintenant.', '现在此处响应的是另一个服务器。', 'Теперь здесь отвечает другой сервер.'],
} satisfies Record<string, Row>

const BROWSER: Record<Lang, string[]> = { en: ['browser'], es: ['navegador'], fr: ['navigateur'], zh: ['浏览器'], ru: ['браузер', 'браузера', 'браузере'] }
const called = (form: number) => (): string => BROWSER[lang()][form] ?? BROWSER[lang()][0]

export const tr = teach(table, { computer: called(0), computerOf: called(1), computerIn: called(2) })
teachHeard(HEARD)
export type Constant = Plain<keyof typeof table>
