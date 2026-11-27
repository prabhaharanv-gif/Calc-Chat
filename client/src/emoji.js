// One single emoji (also flags, skin tones, joined family/profession emojis). The server applies the same rule.
const ONE = /^(?:\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3|\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}]*)*)$/u;
export const isEmoji = (s) => typeof s === 'string' && s.length <= 32 && ONE.test(s);

const list = (s) => s.split(' ');
export const EMOJI_GROUPS = [
  ['Smileys', list('😀 😃 😄 😁 😆 😅 🤣 😂 🙂 😉 😊 😇 🥰 😍 🤩 😘 😋 😛 😜 🤪 😝 🤑 🤗 🤭 🤫 🤔 🤐 🤨 😐 😑 😶 😏 😒 🙄 😬 😌 😔 😪 🤤 😴 😷 🤒 🤕 🤢 🤮 🤧 🥵 🥶 🥴 😵 🤯 🤠 🥳 😎 🤓 😕 😟 🙁 😮 😯 😲 😳 🥺 😨 😰 😥 😢 😭 😱 😖 😣 😞 😓 😩 😫 🥱 😤 😡 😠 🤬 😈 💀 💩 🤡 👻 👽 🤖 🙈 🙉 🙊')],
  ['Hands and people', list('👍 👎 👌 ✌️ 🤞 🤟 🤘 🤙 👈 👉 👆 👇 ☝️ ✋ 🤚 🖖 👋 🤝 🙏 👏 🙌 👐 🤲 💪 ✊ 👊 🤛 🤜 🫶 👀 🧠 👶 🧒 👦 👧 👨 👩 🧓 🙋 🤦 🤷 🙇 💃 🕺 🏃 🚶')],
  ['Hearts and symbols', list('❤️ 🧡 💛 💚 💙 💜 🖤 🤍 🤎 💔 ❣️ 💕 💞 💓 💗 💖 💘 💝 💟 💋 💯 💢 💥 💫 💦 💨 💬 💭 💤 ✅ ❌ ❓ ❗ ⚠️ 🔥 ⭐ 🌟 ✨ ⚡ 🎉 🎊 🎁 🏆 🎂 🌹 💐')],
  ['Animals and nature', list('🐶 🐱 🐭 🐹 🐰 🦊 🐻 🐼 🐨 🐯 🦁 🐮 🐷 🐸 🐵 🐔 🐧 🐦 🦄 🐝 🦋 🐢 🐍 🐙 🐠 🐬 🐅 🐘 🌸 🌺 🌻 🌼 🌵 🌴 🍀 🌈 ☀️ 🌙 ☁️ 🌧️ ❄️ 🌊')],
  ['Food and fun', list('🍏 🍎 🍌 🍉 🍇 🍓 🥭 🍍 🥥 🍅 🥑 🌶️ 🌽 🍞 🧀 🍗 🍔 🍟 🍕 🌮 🍜 🍛 🍚 🍦 🍩 🍫 🍬 🍿 ☕ 🍵 🥤 🍺 🥂 ⚽ 🏀 🏏 🎾 🎮 🎲 🎯 🎵 🎬 📸 🚗 🏍️ ✈️ 🚀 🏠 📱 💻 ⏰ 💰 📚 ✏️ 🔑 🔒')],
];
