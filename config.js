require("dotenv").config();

// Проверяем наличие обязательных переменных
if (!process.env.API_ID || !process.env.API_HASH) {
  console.error("❌ ERROR: API_ID and API_HASH are required!");
  console.error("Please check your .env file");
  process.exit(1);
}

module.exports = {
  apiId: parseInt(process.env.API_ID),
  apiHash: process.env.API_HASH,
  phoneNumber: process.env.PHONE_NUMBER,
  sessionString: process.env.SESSION_STRING || "",

  // Новые настройки
  checkInterval: parseInt(process.env.CHECK_INTERVAL) || 300000,
  saveToSaved: process.env.SAVE_TO_SAVED === "true", // Сохранять в избранное
  downloadPath: process.env.DOWNLOAD_PATH || "./downloads",
  autoDelete: process.env.AUTO_DELETE === "true", // Удалять после отправки
};
