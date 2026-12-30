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
  '{owner} invites you to “{name}”': ['{owner} te invita a “{name}”', '{owner} vous invite sur « {name} »', '{owner} 邀请你使用“{name}”', '{owner} приглашает вас на «{name}»'],
  'Accept': ['Aceptar', 'Accepter', '接受', 'Принять'],
  'Account and Billing': ['Cuenta y facturación', 'Compte et facturation', '账户和账单', 'Аккаунт и оплата'],
  'Account': ['Cuenta', 'Compte', '账户', 'Аккаунт'],
  'Install Still…': ['Instalar Still…', 'Installer Still…', '安装 Still…', 'Установить Still…'],
  'Sign Out': ['Cerrar sesión', 'Se déconnecter', '退出登录', 'Выйти'],
  'Subscribe': ['Suscribirse', 'S’abonner', '订阅', 'Оформить подписку'],
  'Still Cloud can’t be reached. Still keeps trying.': ['No se puede acceder a Still Cloud. Still lo sigue intentando.', 'Still Cloud est injoignable. Still continue d’essayer.', '无法连接 Still Cloud。Still 会继续尝试。', 'Still Cloud недоступен. Still продолжает попытки.'],
  'You’re invited': ['Tienes una invitación', 'Vous avez une invitation', '你收到了邀请', 'Вас приглашают'],
  'Open somebody’s coding sessions here. It’s free for you.': ['Abre aquí las sesiones de programación de otra persona. Para ti es gratis.', 'Ouvrez ici les sessions de code de quelqu’un. C’est gratuit pour vous.', '在这里打开他人的编程会话。对你免费。', 'Открывайте здесь чужие рабочие сессии. Для вас это бесплатно.'],
  'Link your computer': ['Vincula tu equipo', 'Associez votre ordinateur', '关联你的电脑', 'Подключите компьютер'],
  'Your agents run on your computer. Link it once, and its sessions are here, on every device.': ['Tus agentes se ejecutan en tu equipo. Vincúlalo una vez y sus sesiones estarán aquí, en todos tus dispositivos.', 'Vos agents tournent sur votre ordinateur. Associez-le une fois : ses sessions sont ici, sur tous vos appareils.', '你的智能体在你的电脑上运行。只需关联一次，它的会话就会出现在这里，在每台设备上都能打开。', 'Агенты работают на вашем компьютере. Подключите его один раз, и его сессии будут здесь, на всех устройствах.'],
  'Get Still on that computer.': ['Instala Still en ese equipo.', 'Installez Still sur cet ordinateur.', '在那台电脑上安装 Still。', 'Установите Still на этот компьютер.'],
  'In Still, press Still Cloud under Open Workspace, sign in and link it.': ['En Still, pulsa Still Cloud bajo Abrir espacio, inicia sesión y vincúlalo.', 'Dans Still, cliquez sur Still Cloud sous Ouvrir un espace, connectez-vous et associez-le.', '在 Still 中，点按“打开工作区”下方的 Still Cloud，登录并关联。', 'В Still нажмите Still Cloud под кнопкой «Открыть область», войдите и подключите его.'],
  'It opens here by itself.': ['Se abrirá aquí automáticamente.', 'Il s’ouvrira ici tout seul.', '完成后会自动在这里打开。', 'Он откроется здесь сам.'],
  'It has no screen? Use a command': ['¿No tiene pantalla? Usa un comando', 'Il n’a pas d’écran ? Utilisez une commande', '没有屏幕？使用命令', 'Нет экрана? Есть команда'],
  'This account is suspended': ['Esta cuenta está suspendida', 'Ce compte est suspendu', '此账户已停用', 'Этот аккаунт приостановлен'],
  'Your computers can’t be reached through Still Cloud.': ['No se puede acceder a tus equipos a través de Still Cloud.', 'Vos ordinateurs ne sont pas accessibles via Still Cloud.', '无法通过 Still Cloud 访问你的电脑。', 'Ваши компьютеры недоступны через Still Cloud.'],
  'Your subscription has ended': ['Tu suscripción ha terminado', 'Votre abonnement est terminé', '你的订阅已结束', 'Подписка закончилась'],
  'Your free trial has ended': ['Tu prueba gratuita ha terminado', 'Votre essai gratuit est terminé', '你的免费试用已结束', 'Бесплатный пробный период закончился'],
  'Subscribe to reach your computers again. They stay linked, and their sessions keep running.': ['Suscríbete para volver a acceder a tus equipos. Siguen vinculados y sus sesiones continúan en ejecución.', 'Abonnez-vous pour accéder à nouveau à vos ordinateurs. Ils restent associés, et leurs sessions continuent.', '订阅后即可再次访问你的电脑。它们仍保持关联，会话也在继续运行。', 'Оформите подписку, чтобы снова открывать свои компьютеры. Они остаются привязанными, а их сессии продолжают работать.'],
} satisfies Record<string, Row>

const BROWSER: Record<Lang, string[]> = { en: ['browser'], es: ['navegador'], fr: ['navigateur'], zh: ['浏览器'], ru: ['браузер', 'браузера', 'браузере'] }
const called = (form: number) => (): string => BROWSER[lang()][form] ?? BROWSER[lang()][0]

export const tr = teach(table, { computer: called(0), computerOf: called(1), computerIn: called(2) })
teachHeard(HEARD)
export type Constant = Plain<keyof typeof table>
