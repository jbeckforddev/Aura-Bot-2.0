# Aura Reed Bot 2.0

![Aura Reed Bot](https://cdn.dix.lat/me/izijnp-c91x-ozzy3t-433130.jpg)

![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=for-the-badge&logo=typescript&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)
![SQLite](https://img.shields.io/badge/SQLite-003B57?style=for-the-badge&logo=sqlite&logoColor=white)
![Android](https://img.shields.io/badge/Termux-Android-3DDC84?style=for-the-badge&logo=android&logoColor=white)
![License](https://img.shields.io/badge/License-MIT-8B5CF6?style=for-the-badge)

## 📌 Descripción

Aura Reed Bot es un bot multifuncional de WhatsApp desarrollado en TypeScript sobre Baileys, con una arquitectura modular orientada al rendimiento, la administración de grupos y la gestión de múltiples sesiones.

## 🚀 Características

- Más de 250 comandos y aproximadamente 930 alias en la versión probada.
- Administración de grupos, entretenimiento, utilidades y stickers.
- Sistema de Prem-Bots y Sub-Bots.
- Vinculación mediante código QR o código de emparejamiento.
- Persistencia de datos mediante SQLite.
- Carga modular y recarga automática de plugins durante el desarrollo.
- Procesamiento multimedia mediante FFmpeg y Sharp.
- Configuración personalizable y soporte de idiomas por usuario y grupo.
- Registro de operaciones y errores.
- Ejecución en PC, VPS y Android mediante Termux.

## 🧱 Requisitos

- Node.js 22 o superior, compatible con las dependencias instaladas.
- Git y npm.
- Una cuenta de WhatsApp personal o Business compatible con la vinculación.
- Conexión estable a Internet.
- PC, VPS o dispositivo Android con recursos suficientes.

## 📦 Instalación

```bash
git clone https://github.com/jerielweb/Aura-Bot-2.0.git
cd Aura-Bot-2.0
npm install
```

### Iniciar el bot

```bash
npm start
```

### Modo desarrollo

```bash
npm test
```

### Compilar TypeScript

```bash
npm run build
```

## 📱 Instalación en Android (Termux)

Utiliza una versión actualizada de Termux.

```bash
pkg update && pkg upgrade -y
pkg install git nodejs-lts python make clang binutils pkg-config ffmpeg -y
npm install -g node-gyp
git clone https://github.com/jerielweb/Aura-Bot-2.0.git
cd Aura-Bot-2.0
export FFMPEG_BIN="$PREFIX/bin/ffmpeg"
export PYTHON="$PREFIX/bin/python"
export CC=clang
export CXX=clang++
npm install
```

### Reparar better-sqlite3 si falta el módulo nativo

```bash
cd ~/Aura-Bot-2.0/node_modules/better-sqlite3
node-gyp rebuild --nodedir="$PREFIX"
cd ~/Aura-Bot-2.0
```

### Reparar Sharp si no carga en Android ARM64

Instala libvips y verifica que su versión sea compatible con la requerida por Sharp:

```bash
pkg install libvips -y
pkg-config --modversion vips-cpp
```

Si es compatible, intenta compilar el módulo:

```bash
export SHARP_FORCE_GLOBAL_LIBVIPS=1
cd ~/Aura-Bot-2.0/node_modules/sharp
node-gyp rebuild --directory=src --nodedir="$PREFIX"
cd ~/Aura-Bot-2.0
```

Como alternativa, si la compilación nativa no es viable, prueba el backend WebAssembly:

```bash
npm install --no-save @img/sharp-wasm32
```

Verifica las dependencias antes de iniciar:

```bash
node -e "const db = require('better-sqlite3')(':memory:'); console.log(db.prepare('SELECT 1 AS ok').get()); db.close()"
node -e "console.log(require('sharp').versions)"
termux-wake-lock
npm start
```

> La ejecución en Android ARM64 se ha probado con éxito hasta la vinculación de WhatsApp. La instalación de módulos nativos puede variar según las versiones de Node.js, Termux y sus paquetes. Para funcionamiento prolongado, configura Termux sin restricciones de batería. Android puede cerrar procesos en segundo plano.

## 🔗 Vinculación

Al iniciar por primera vez, selecciona uno de los métodos disponibles:

1. Código QR desde la terminal.
2. Código de emparejamiento mediante número telefónico.

No compartas tus credenciales ni los archivos de la carpeta `sessions/`.

## 🔑 Claves de respaldo de AlyaCore

El bot puede rotar automáticamente entre varias claves de AlyaCore cuando el proveedor rechaza una clave por autenticación o límite de uso (`401`, `403` o `429`). La clave principal se toma de `ALYA_API_KEY` si está definida; las claves adicionales se indican en `ALYA_API_KEYS`, separadas por comas. No guardes claves privadas en el repositorio.

Ejemplo de variables de entorno (configúralas en el entorno donde ejecutas el bot):

```bash
ALYA_API_KEY=tu_clave_principal
ALYA_API_KEYS=tu_clave_secundaria,tu_clave_terciaria
```

Si no defines estas variables, se conserva la clave configurada actualmente en `config.ts`. El fallback se aplica a las peticiones AlyaCore realizadas mediante los transportes compartidos y a las integraciones directas adaptadas.

## 🧩 Estructura principal

```text
Aura-Bot-2.0/
├── cmd/               # Plugins y comandos
├── data/              # Datos y registros de operación
├── sessions/          # Sesiones de WhatsApp
├── scripts/           # Scripts auxiliares
├── main.ts            # Punto de entrada
├── package.json       # Dependencias y scripts
└── README.md          # Documentación
```

## 🛠️ Contribuir

1. Haz un fork del repositorio.
2. Crea una rama para tus cambios.
3. Prueba los cambios localmente.
4. Envía un pull request.

## 👥 Colaboradores

- [𝕱𝖊𝖗𝖓𝖆𝖓𝖉𝖔](https://github.com/Fer2809fl)
- [Jeriel](https://github.com/jerielweb)
- [DuarteXV](https://github.com/DuarteXV)

## ⚠️ Aviso

Este proyecto no está afiliado oficialmente a WhatsApp ni a Meta. El uso de clientes no oficiales puede implicar restricciones o suspensión de cuentas. Utiliza el bot de forma responsable.

## 📄 Licencia

Este proyecto utiliza la licencia MIT.

---

**Aura Reed Bot — Powered by Jeriel B.**