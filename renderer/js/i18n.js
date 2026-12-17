const STORAGE_KEY = 'librimmich.language';

const translations = {
  'Library': 'Biblioteca',
  'Memories': 'Recuerdos',
  'New Slideshow': 'Nueva presentación',
  'Studio': 'Estudio',
  'Clean Up': 'Limpiar',
  'Albums': 'Álbumes',
  'Folders': 'Carpetas',
  'People': 'Personas',
  'Places': 'Lugares',
  'Search': 'Buscar',
  'Discover': 'Descubrir',
  'Year in Review': 'Resumen del año',
  'Photo Quiz': 'Concurso de fotos',
  'Media': 'Contenido',
  'Favorites': 'Favoritos',
  'Videos': 'Vídeos',
  'Recently Added': 'Añadidos recientemente',
  'Settings': 'Configuración',
  'Back': 'Atrás',
  'Your server can’t be reached — showing what was saved on this PC': 'No se puede acceder al servidor; se muestra lo guardado en este equipo',
  'Offline · saved data': 'Sin conexión · datos guardados',
  'Full screen (F11)': 'Pantalla completa (F11)',
  'Search your library — try “beach at sunset”': 'Busca en tu biblioteca — prueba «playa al atardecer»',
  'Switch account': 'Cambiar de cuenta',
  'Signed in': 'Sesión iniciada',
  'Accounts on this PC': 'Cuentas en este equipo',
  'Sign in as someone else': 'Iniciar sesión con otra cuenta',
  'Add an account…': 'Añadir una cuenta…',
  'Add an account': 'Añadir una cuenta',
  'Account': 'Cuenta',
  'You': 'Tú',
  'In use': 'En uso',
  'Switch': 'Cambiar',
  'Remove this account from this PC': 'Quitar esta cuenta de este equipo',
  'Something went wrong': 'Algo salió mal',
  'Try again': 'Volver a intentarlo',
  'Language': 'Idioma',
  'English': 'English',
  'Español': 'Español',
  'Connect to Immich': 'Conectar con Immich',
  'Enter your server address and an API key (Immich → Account Settings → API Keys). Your key is stored encrypted on this PC.': 'Introduce la dirección del servidor y una clave API (Immich → Configuración de la cuenta → Claves API). La clave se guarda cifrada en este equipo.',
  'Server URL': 'URL del servidor',
  'API key': 'Clave API',
  'Needs read access to assets, albums, people, memories and maps.': 'Necesita permiso de lectura para archivos, álbumes, personas, recuerdos y mapas.',
  'Paste an API key': 'Pega una clave API',
  'Please enter an API key.': 'Introduce una clave API.',
  'Connecting…': 'Conectando…',
  'Save': 'Guardar',
  'Close': 'Cerrar',
  'Sign out': 'Cerrar sesión',
  'Accounts': 'Cuentas',
  'Slideshow speed': 'Velocidad de la presentación',
  'Slideshow transition': 'Transición de la presentación',
  'Show captions (place and date) in slideshows': 'Mostrar lugar y fecha en las presentaciones',
  'Include videos in slideshows': 'Incluir vídeos en las presentaciones',
  'Theme': 'Tema',
  'Dark': 'Oscuro',
  'Light': 'Claro',
  'Match Windows': 'Usar el tema de Windows',
  'Match device': 'Usar el tema del dispositivo',
  'Play music during slideshows': 'Reproducir música durante las presentaciones',
  'Choose music folder…': 'Elegir carpeta de música…',
  'No folder chosen — a gentle generated ambient soundtrack plays instead.': 'No se eligió una carpeta; se reproducirá música ambiental generada.',
  'Updates are checked for you every few hours.': 'Se buscan actualizaciones automáticamente cada pocas horas.',
  'Check for updates': 'Buscar actualizaciones',
  'Checking…': 'Comprobando…',
  'You have the latest version.': 'Ya tienes la última versión.',
  'Could not check for updates.': 'No se pudieron buscar actualizaciones.',
  'Already checking or downloading an update…': 'Ya se está comprobando o descargando una actualización…',
  'Updates are off when running from source.': 'Las actualizaciones no están disponibles al ejecutar desde el código fuente.',
  'Calculating…': 'Calculando…',
  'Check API key permissions': 'Comprobar permisos de la clave API',
  'Clear saved data': 'Borrar datos guardados',
  'Cache cleared.': 'Caché borrada.',
  'Connect': 'Conectar',
  'Could not reach the server. Check your connection.': 'No se pudo acceder al servidor. Comprueba tu conexión.',
  'Sign in': 'Iniciar sesión',
  'Signing in…': 'Iniciando sesión…',
  'Email': 'Correo electrónico',
  'Password': 'Contraseña',
  'Use an API key instead': 'Usar una clave API',
  'Use email and password instead': 'Usar correo y contraseña',
  'Sign in with your Immich account': 'Inicia sesión con tu cuenta de Immich',
  'Sign in with an Immich API key': 'Inicia sesión con una clave API de Immich',
  'Make one in Immich under Account Settings, API Keys.': 'Créala en Immich, en Configuración de la cuenta → Claves API.',
  'Wrong email or password.': 'Correo electrónico o contraseña incorrectos.',
  'That API key was not accepted.': 'La clave API no es válida.',
  'No photos found': 'No se encontraron fotos',
  'No photos found.': 'No se encontraron fotos.',
  'Loading…': 'Cargando…',
  'Loading folders…': 'Cargando carpetas…',
  'No folders found. Immich lists folders once it has indexed your library’s file paths.': 'No se encontraron carpetas. Immich las mostrará cuando haya indexado las rutas de los archivos de tu biblioteca.',
  'Photos in this folder': 'Fotos en esta carpeta',
  'On the map': 'En el mapa',
  'Slideshow': 'Presentación',
  'Play': 'Reproducir',
  'Pause': 'Pausar',
  'Cancel': 'Cancelar',
  'Delete': 'Eliminar',
  'Done': 'Listo',
  'Next': 'Siguiente',
  'Previous': 'Anterior',
  'All': 'Todo',
  'Today': 'Hoy',
  'Yesterday': 'Ayer',
  'This year': 'Este año',
  'No results': 'Sin resultados',
  'No photos yet': 'Todavía no hay fotos',
  'No albums found': 'No se encontraron álbumes',
  'No people found': 'No se encontraron personas',
  'No memories yet': 'Todavía no hay recuerdos',
  'Choose a song…': 'Elegir una canción…',
  'No song: soft generated music, no beat cutting': 'Sin canción: música suave generada, sin cortes al ritmo',
  'Fast': 'Rápido',
  'Normal': 'Normal',
  'Calm': 'Tranquilo',
  'Place': 'Lugar',
  'Any country': 'Cualquier país',
  'Fewer': 'Menos',
  'More': 'Más',
  'Guess the year': 'Adivina el año',
  'When was it taken?': '¿Cuándo se tomó?',
  'Your photos all come from one year, so the year game will be easy!': 'Todas tus fotos son del mismo año; ¡este juego será fácil!',
  'Question': 'Pregunta',
  'Couldn’t load your library': 'No se pudo cargar tu biblioteca',
  'One-click reel': 'Reel con un clic',
  'Junk finder': 'Buscador de fotos innecesarias',
  'Couldn’t open that photo': 'No se pudo abrir esa foto',
  'Upload to Immich': 'Subir a Immich',
  'Hide with': 'Ocultar con',
  'Blur': 'Desenfocar',
  'Pixelate': 'Pixelar',
  'Photo Editor': 'Editor de fotos',
  'Video Creator': 'Creador de vídeos',
  'Growing up': 'Creciendo',
  'Toggle unnamed': 'Mostrar u ocultar personas sin nombre',
  'Create and edit your photos and videos': 'Crea y edita tus fotos y vídeos',
  'Every photo with a location, on the map': 'Todas tus fotos con ubicación, en el mapa',
  'How well do you know your own photos?': '¿Cuánto sabes de tus propias fotos?',
  'Your year in photos, worked out from your library': 'Tu año en fotos, creado a partir de tu biblioteca',
  'Screenshots, receipts, blurry and accidental photos, gathered for a quick tidy-up. Favourites are never included.': 'Capturas, recibos y fotos borrosas o accidentales, reunidas para limpiar rápidamente. Los favoritos nunca se incluyen.',
  'Pick who or what it’s about and a song. The photos are chosen and cut to the music for you.': 'Elige quién o qué aparece y una canción. Las fotos se seleccionan y editan al ritmo de la música.',
  'The photos you love': 'Las fotos que más te gustan',
  'Smart search finds photos by what’s in them': 'La búsqueda inteligente encuentra fotos por su contenido',
  'Combine what’s in the photo with who, where, when and how it was taken': 'Combina lo que aparece en la foto con quién, dónde, cuándo y cómo se tomó',
  'item': 'elemento',
  'items': 'elementos',
  'folder': 'carpeta',
  'folders': 'carpetas',
  'album': 'álbum',
  'albums': 'álbumes',
  'photo': 'foto',
  'photos': 'fotos',
  'year': 'año',
  'years': 'años',
  'Your server can’t be reached': 'No se puede acceder al servidor',
};

const preferredLanguage = () => {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'en' || saved === 'es') return saved;
  } catch { /* storage may be unavailable */ }
  return navigator.language?.toLowerCase().startsWith('es') ? 'es' : 'en';
};

export let language = preferredLanguage();
document.documentElement.lang = language;

export function t(value) {
  const text = String(value);
  if (language !== 'es') return text;
  if (translations[text]) return translations[text];
  let match = text.match(/^(\d+) seconds per photo$/);
  if (match) return `${match[1]} segundos por foto`;
  match = text.match(/^Results for “(.+)”$/);
  if (match) return `Resultados para “${match[1]}”`;
  match = text.match(/^Couldn’t load your library: (.+)$/);
  if (match) return `No se pudo cargar tu biblioteca: ${match[1]}`;
  match = text.match(/^Couldn’t open that photo: (.+)$/);
  if (match) return `No se pudo abrir esa foto: ${match[1]}`;
  match = text.match(/^Nothing to clean up in (.+)\.$/);
  if (match) return `No hay nada que limpiar en ${match[1]}.`;
  match = text.match(/^Nothing found for (.+)\.$/);
  if (match) return `No se encontraron resultados para ${match[1]}.`;
  match = text.match(/^Version (.+) is available\. Check again when you want to install it\.$/);
  if (match) return `La versión ${match[1]} está disponible. Vuelve a comprobarlo cuando quieras instalarla.`;
  match = text.match(/^Version (.+) is downloaded\. It installs when you close the app\.$/);
  if (match) return `La versión ${match[1]} se descargó. Se instala al cerrar la aplicación.`;
  match = text.match(/^Version (.+) is in your Downloads folder\.$/);
  if (match) return `La versión ${match[1]} está en la carpeta Descargas.`;
  match = text.match(/^Installing version (.+)…$/);
  if (match) return `Instalando la versión ${match[1]}…`;
  match = text.match(/^Could not check for updates: (.+)$/);
  if (match) return `No se pudieron buscar actualizaciones: ${match[1]}`;
  match = text.match(/^Found (\d+) tracks\. They’ll shuffle during slideshows\.$/);
  if (match) return `Se encontraron ${match[1]} pistas. Se reproducirán en orden aleatorio durante las presentaciones.`;
  match = text.match(/^Saved on this PC: (.+) MB of thumbnails and lists \(lets the app open instantly and work offline\)\.$/);
  if (match) return `Guardado en este equipo: ${match[1]} MB de miniaturas y listas (permite abrir la aplicación al instante y trabajar sin conexión).`;
  match = text.match(/^Question (\d+) of (\d+)$/);
  if (match) return `Pregunta ${match[1]} de ${match[2]}`;
  return text;
}

export function setLanguage(next) {
  if (next !== 'en' && next !== 'es') throw new Error(`Unsupported language: ${next}`);
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch (e) {
    throw new Error(`Could not save language preference: ${e.message}`);
  }
  location.reload();
}

function translateNode(node) {
  if (node.nodeType === Node.TEXT_NODE) {
    const translated = t(node.nodeValue.trim());
    if (translated !== node.nodeValue.trim()) {
      const leading = node.nodeValue.match(/^\s*/)[0];
      const trailing = node.nodeValue.match(/\s*$/)[0];
      node.nodeValue = leading + translated + trailing;
    }
    return;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return;
  for (const attr of ['title', 'placeholder', 'aria-label']) {
    if (node.hasAttribute(attr)) node.setAttribute(attr, t(node.getAttribute(attr)));
  }
  node.childNodes.forEach(translateNode);
}

if (language === 'es') {
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === 'characterData') translateNode(record.target);
      else record.addedNodes.forEach(translateNode);
    }
  });
  observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true });
  translateNode(document.documentElement);
}
