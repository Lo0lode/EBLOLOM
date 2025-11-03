const { TelegramClient } = require("telegram");
const { StringSession } = require("telegram/sessions");
const { Api } = require("telegram");
const input = require("input");
const readline = require("readline");
const config = require("./config");
const logger = require("./utils/logger");
const { monitorStories, processAndSaveStory } = require("./handlers");

// Глобальные переменные
let client = null;
const monitoredUsers = new Map();

// Инициализация клиента
async function initializeClient() {
  try {
    logger.info("Initializing Telegram client...");

    // ДЕБАГ: Проверяем значения
    console.log("🔧 Debug config:", {
      apiId: config.apiId,
      apiHash: config.apiHash ? "***" + config.apiHash.slice(-4) : "MISSING",
      hasApiId: !!config.apiId,
      hasApiHash: !!config.apiHash,
    });

    if (!config.apiId || !config.apiHash) {
      throw new Error("API_ID or API_HASH is missing. Check your .env file");
    }

    const session = new StringSession(config.sessionString || "");

    client = new TelegramClient(session, config.apiId, config.apiHash, {
      connectionRetries: 5,
      useWSS: false,
    });

    // Подключаемся к Telegram
    await client.start({
      phoneNumber: async () =>
        config.phoneNumber ||
        (await input.text("Please enter your phone number: ")),
      password: async () =>
        await input.text("Please enter your password (if 2FA): "),
      phoneCode: async () =>
        await input.text("Please enter the code you received: "),
      onError: (err) => logger.error("Connection error:", err),
    });

    // Сохраняем сессию
    const newSessionString = client.session.save();
    logger.info("Session string:", newSessionString);
    console.log("💾 Session string (save to .env):", newSessionString);

    // Выводим информацию о пользователе
    const me = await client.getMe();
    logger.info(
      `Successfully logged in as: ${me.username || me.firstName} (ID: ${me.id})`
    );
    console.log(`✅ Logged in as: ${me.username || me.firstName}`);

    return client;
  } catch (error) {
    logger.error("Failed to initialize client:", error);
    console.error("💥 Error details:", error.message);
    throw error;
  }
}

// Функция для добавления пользователя в мониторинг
async function addUserToMonitoring(username) {
  try {
    if (monitoredUsers.has(username)) {
      return { success: false, message: "User already being monitored" };
    }

    const user = await client.getEntity(username);
    monitoredUsers.set(username, {
      id: user.id,
      username: username,
      lastChecked: Date.now(),
      lastStories: [],
    });

    logger.info(`Added ${username} to monitoring`);
    return { success: true, message: `Now monitoring ${username}` };
  } catch (error) {
    logger.error(`Error adding user ${username} to monitoring:`, error);
    return { success: false, message: "User not found or access denied" };
  }
}

// Функция получения всех историй пользователя
async function getAllUserStories(username) {
  try {
    const user = await client.getEntity(username);
    console.log(`🔍 Getting stories for user: ${username} (ID: ${user.id})`);

    const result = await client.invoke(
      new Api.stories.GetPeerStories({
        peer: new Api.InputPeerUser({
          userId: user.id,
          accessHash: user.accessHash,
        }),
      })
    );

    console.log("🔍 Raw result structure:", Object.keys(result));

    // ИСПРАВЛЕНИЕ: Правильно извлекаем истории
    let stories = [];

    if (result && result.stories && result.stories.stories) {
      // Структура: result.stories.stories
      stories = result.stories.stories;
      console.log(
        `✅ Found ${stories.length} stories in result.stories.stories`
      );
    } else if (result && Array.isArray(result.stories)) {
      // Альтернативная структура
      stories = result.stories;
      console.log(`✅ Found ${stories.length} stories in result.stories`);
    } else if (
      result &&
      result.peerStories &&
      Array.isArray(result.peerStories.stories)
    ) {
      // Еще одна возможная структура
      stories = result.peerStories.stories;
      console.log(
        `✅ Found ${stories.length} stories in result.peerStories.stories`
      );
    } else {
      console.log("❌ No stories found in expected locations");
      console.log("🔍 Available keys:", Object.keys(result));
      if (result.stories) {
        console.log("🔍 result.stories keys:", Object.keys(result.stories));
      }
    }

    return stories;
  } catch (error) {
    console.log(`❌ Error getting stories: ${error.message}`);
    throw error;
  }
}

// Функция получения последних историй пользователя
async function getRecentUserStories(username, limit = 100) {
  try {
    const stories = await getAllUserStories(username);
    return stories.slice(0, limit);
  } catch (error) {
    logger.error(`Error getting recent stories for ${username}:`, error);
    throw error;
  }
}

// Функция скачивания ВСЕХ доступных историй
async function downloadAllStories(username) {
  try {
    console.log(`\n📥 Starting download of ALL stories from ${username}...`);

    const allStories = await getAllUserStories(username);

    if (!Array.isArray(allStories)) {
      console.log("❌ Stories data is not an array:", typeof allStories);
      console.log("💡 Actual data:", allStories);
      return;
    }

    console.log(`✅ Found ${allStories.length} stories from ${username}`);

    if (allStories.length === 0) {
      console.log("❌ No stories found for this user");
      console.log("💡 Possible reasons:");
      console.log("   - User has no active stories");
      console.log("   - Stories are expired (only last 24h available)");
      console.log("   - Privacy settings prevent access");
      console.log("   - User has closed account or is bot");
      return;
    }

    // Скачиваем каждую историю
    let downloaded = 0;
    let failed = 0;

    for (const story of allStories) {
      try {
        const storyDate = new Date(story.date * 1000).toLocaleString();
        console.log(
          `\n📥 [${downloaded + 1}/${
            allStories.length
          }] Downloading story from ${storyDate}...`
        );
        console.log("🔍 Story info:", {
          id: story.id,
          type: story.media?.className,
          date: story.date,
          expireDate: story.expireDate
            ? new Date(story.expireDate * 1000).toLocaleString()
            : "N/A",
        });

        await processAndSaveStory(client, username, story, true);
        downloaded++;
      } catch (error) {
        console.log(`❌ Failed to download story: ${error.message}`);
        failed++;
      }

      // Задержка между скачиваниями
      await new Promise((resolve) => setTimeout(resolve, 800));
    }

    console.log(`\n🎉 Download completed!`);
    console.log(`✅ Success: ${downloaded}`);
    console.log(`❌ Failed: ${failed}`);
    console.log(`📊 Total: ${allStories.length}`);
  } catch (error) {
    console.error(
      `💥 Error downloading stories from ${username}:`,
      error.message
    );
    console.log("💡 This might be because:");
    console.log("   - User has no stories");
    console.log("   - Stories are expired (only last 24h available)");
    console.log("   - Privacy settings prevent access");
    console.log("   - User has closed account");
    console.log("   - API limitations");
  }
}

// Функция скачивания только свежих историй
async function downloadRecentStories(username, days = 7) {
  try {
    console.log(
      `\n📥 Downloading stories from ${username} from last ${days} days...`
    );

    const stories = await getRecentUserStories(username, 200);

    if (!stories || stories.length === 0) {
      console.log("❌ No stories found");
      console.log(
        "💡 Note: Only active stories (last 24 hours) are available via API"
      );
      return;
    }

    const cutoffTime = Date.now() / 1000 - days * 24 * 60 * 60;
    const recentStories = stories.filter((story) => story.date >= cutoffTime);

    console.log(
      `✅ Found ${recentStories.length} stories from last ${days} days`
    );

    if (recentStories.length === 0) {
      console.log("❌ No recent stories found");
      return;
    }

    let downloaded = 0;
    let failed = 0;

    for (const story of recentStories) {
      try {
        const storyDate = new Date(story.date * 1000).toLocaleString();
        console.log(
          `\n📥 [${downloaded + 1}/${
            recentStories.length
          }] Downloading story from ${storyDate}...`
        );

        await processAndSaveStory(client, username, story, true);
        downloaded++;
      } catch (error) {
        console.log(`❌ Failed to download story: ${error.message}`);
        failed++;
      }

      await new Promise((resolve) => setTimeout(resolve, 500));
    }

    console.log(`\n🎉 Download completed!`);
    console.log(`✅ Success: ${downloaded}`);
    console.log(`❌ Failed: ${failed}`);
    console.log(`📊 Total: ${recentStories.length}`);
  } catch (error) {
    console.error(`💥 Error:`, error.message);
  }
}

// Основная функция мониторинга
async function startMonitoring() {
  logger.info("Starting stories monitoring...");

  setInterval(async () => {
    if (monitoredUsers.size === 0) return;

    console.log(`\n🔍 Checking ${monitoredUsers.size} users...`);
    for (const [username, userData] of monitoredUsers) {
      try {
        await monitorStories(client, username, userData);
      } catch (error) {
        logger.error(`Error monitoring ${username}:`, error);
      }
    }
  }, config.checkInterval);
}

// Обработчик команд
function setupCommandHandler() {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    prompt: "🤖 BOT> ",
  });

  console.log("\n=== 🤖 Telegram Stories Bot ===");
  console.log("Commands:");
  console.log("/add username - Add user to monitoring");
  console.log("/remove username - Remove user");
  console.log("/list - Show monitored users");
  console.log("/download_all username - Download ALL stories");
  console.log("/download_recent username [days] - Download recent stories");
  console.log("/help - Show commands");
  console.log("/exit - Quit\n");

  rl.prompt();

  rl.on("line", async (line) => {
    const command = line.trim();

    if (command.startsWith("/add ")) {
      const username = command.split(" ")[1];
      const result = await addUserToMonitoring(username);
      console.log(result.message);
    } else if (command === "/list") {
      const users = Array.from(monitoredUsers.keys());
      if (users.length > 0) {
        console.log("📋 Monitored users:", users.join(", "));
      } else {
        console.log("📋 No users being monitored");
      }
    } else if (command.startsWith("/remove ")) {
      const username = command.split(" ")[1];
      if (monitoredUsers.delete(username)) {
        console.log(`✅ Removed ${username}`);
      } else {
        console.log(`❌ ${username} not found`);
      }
    } else if (command.startsWith("/download_all ")) {
      const username = command.split(" ")[1];
      await downloadAllStories(username);
    } else if (command.startsWith("/download_recent ")) {
      const username = command.split(" ")[1];
      const days = parseInt(command.split(" ")[2]) || 7;
      await downloadRecentStories(username, days);
    } else if (command === "/help") {
      console.log("💡 Available commands:");
      console.log("/add username - Add user to monitoring");
      console.log("/remove username - Remove user from monitoring");
      console.log("/list - Show monitored users");
      console.log("/download_all username - Download ALL stories");
      console.log(
        "/download_recent username [days] - Download recent stories (default: 7 days)"
      );
      console.log("/help - Show this help");
      console.log("/exit - Stop bot");
    } else if (command === "/exit") {
      console.log("👋 Goodbye!");
      rl.close();
      process.exit(0);
    } else if (command) {
      console.log("❌ Unknown command. Type /help");
    }

    rl.prompt();
  });

  rl.on("close", () => {
    console.log("Goodbye!");
    process.exit(0);
  });
}

// Главная функция
async function main() {
  try {
    await initializeClient();
    setupCommandHandler();
    await startMonitoring();

    console.log("\n=== Bot is running! ===");
    console.log("🤖 Monitoring is active");
    console.log("💾 Files will be saved to:", config.downloadPath);
    console.log("📱 New stories will be sent to Saved Messages");
    console.log(
      "💡 Note: Only active stories (last 24h) are available via API"
    );
    console.log("⌨️  Type /help for commands\n");
  } catch (error) {
    logger.error("Fatal error:", error);
    console.error("💥 Fatal error:", error.message);
    process.exit(1);
  }
}

// Обработка graceful shutdown
process.on("SIGINT", async () => {
  logger.info("Shutting down...");
  console.log("\n👋 Shutting down...");
  if (client) {
    await client.disconnect();
  }
  process.exit(0);
});

// Запуск приложения
if (require.main === module) {
  main();
}

module.exports = {
  addUserToMonitoring,
  downloadAllStories,
  downloadRecentStories,
  monitoredUsers,
  getClient: () => client,
};
