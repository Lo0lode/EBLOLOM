const fs = require("fs").promises;
const path = require("path");
const { Api } = require("telegram");
const config = require("./config");
const logger = require("./utils/logger");

/**
 * Мониторинг новых историй пользователя
 */
async function monitorStories(client, username, userData) {
  try {
    logger.debug(`Checking stories for ${username}`);

    const user = await client.getEntity(username);

    // Получаем истории пользователя - ПРАВИЛЬНЫЙ МЕТОД
    const stories = await client.invoke(
      new Api.stories.GetPeerStories({
        peer: user,
      })
    );

    if (stories && stories.stories && stories.stories.length > 0) {
      const currentStoryIds = stories.stories.map((s) => s.id);
      const newStories = stories.stories.filter(
        (story) =>
          !userData.lastStories.includes(story.id) && isStoryRecent(story)
      );

      if (newStories.length > 0) {
        logger.info(`Found ${newStories.length} new stories from ${username}`);

        // Обрабатываем новые истории
        for (const story of newStories) {
          await processAndSaveStory(client, username, story, false);
        }

        // Обновляем данные
        userData.lastStories = currentStoryIds;
        userData.lastChecked = Date.now();
      }
    }
  } catch (error) {
    if (error.message.includes("STORIES_UNAVAILABLE")) {
      logger.warn(`No access to stories of ${username}`);
    } else if (error.message.includes("USERNAME_NOT_OCCUPIED")) {
      logger.warn(`User ${username} not found`);
    } else {
      logger.error(`Error monitoring ${username}:`, error);
      console.log(`❌ Monitoring error for ${username}:`, error.message);
    }
  }
}

/**
 * Получение всех историй пользователя (архив)
 */
async function getAllUserStories(client, username) {
  try {
    const user = await client.getEntity(username);
    let allStories = [];
    let offsetId = 0;
    let hasMore = true;

    while (hasMore) {
      const result = await client.invoke(
        new Api.stories.GetStoriesArchive({
          peer: user,
          offsetId: offsetId,
          limit: 100,
        })
      );

      if (result && result.stories && result.stories.length > 0) {
        allStories = allStories.concat(result.stories);
        offsetId = result.stories[result.stories.length - 1].id;

        // Если получили меньше 100, значит это последняя пачка
        if (result.stories.length < 100) {
          hasMore = false;
        }
      } else {
        hasMore = false;
      }

      // Небольшая задержка чтобы не спамить API
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }

    return allStories;
  } catch (error) {
    logger.error(`Error getting stories archive for ${username}:`, error);
    throw error;
  }
}

/**
 * Получение последних историй пользователя
 */
async function getRecentUserStories(client, username, limit = 100) {
  try {
    const user = await client.getEntity(username);

    const result = await client.invoke(
      new Api.stories.GetPeerStories({
        peer: user,
      })
    );

    if (result && result.stories) {
      return result.stories.slice(0, limit);
    }

    return [];
  } catch (error) {
    logger.error(`Error getting recent stories for ${username}:`, error);
    throw error;
  }
}

/**
 * Основная функция обработки и сохранения истории
 */
async function processAndSaveStory(
  client,
  username,
  story,
  bulkDownload = false
) {
  try {
    if (!bulkDownload) {
      console.log("\n📱 New Story Alert!");
      console.log(`👤 From: ${username}`);
      console.log(`🕒 Date: ${new Date(story.date * 1000).toLocaleString()}`);
      console.log(`📊 Type: ${story.className}`);
    }

    // 1. Скачиваем историю
    const filePath = await downloadStory(client, username, story);

    if (filePath) {
      // 2. Отправляем в избранное (только если не массовое скачивание)
      if (!bulkDownload && config.saveToSaved) {
        await sendToSavedMessages(client, filePath, username, story);
      }

      // 3. Очищаем временные файлы (опционально)
      if (config.autoDelete) {
        await fs.unlink(filePath);
        if (!bulkDownload) {
          console.log("🗑 Temporary file deleted");
        }
      } else {
        if (!bulkDownload) {
          console.log("💾 File saved:", filePath);
        }
      }
    }

    return true;
  } catch (error) {
    logger.error(`Error processing story ${story.id} from ${username}:`, error);
    throw error;
  }
}

/**
 * Скачивание истории на диск
 */
async function downloadStory(client, username, story) {
  try {
    // Создаем директорию для загрузок
    const downloadDir = path.join(config.downloadPath, username);
    await fs.mkdir(downloadDir, { recursive: true });

    // Генерируем имя файла
    const timestamp = new Date(story.date * 1000)
      .toISOString()
      .replace(/[:.]/g, "-");
    const fileExtension = getFileExtension(story);
    const fileName = `story_${timestamp}_${story.id}.${fileExtension}`;
    const filePath = path.join(downloadDir, fileName);

    // Проверяем, не скачан ли файл уже
    try {
      await fs.access(filePath);
      console.log("⏭️ File already exists, skipping");
      return filePath;
    } catch {
      // Файл не существует, продолжаем скачивание
    }

    // Скачиваем медиа
    console.log(`💾 Downloading to: ${filePath}`);

    const result = await client.downloadMedia(story.media, {
      outputFile: filePath,
    });

    // Проверяем, что файл создан
    try {
      const stats = await fs.stat(filePath);
      if (stats.size > 0) {
        console.log("✅ Download completed");
        return filePath;
      } else {
        throw new Error("Downloaded file is empty");
      }
    } catch (statError) {
      throw new Error("Downloaded file not found");
    }
  } catch (error) {
    logger.error("Download failed:", error);
    throw new Error(`Download failed: ${error.message}`);
  }
}

/**
 * Отправка истории в избранное
 */
async function sendToSavedMessages(client, filePath, username, story) {
  try {
    // Получаем диалог "Избранное" (Saved Messages)
    const savedMessages = await client.getEntity("me");

    // Создаем подпись
    const caption = `📱 Story from @${username}\n🕒 ${new Date(
      story.date * 1000
    ).toLocaleString()}\n#${username.replace(/[^a-zA-Z0-9_]/g, "")}_stories`;

    // Проверяем размер файла
    const stats = await fs.stat(filePath);
    const fileSizeMB = stats.size / (1024 * 1024);

    if (fileSizeMB > 50) {
      console.log("⚠️ File too large for Telegram, skipping send to saved");
      return;
    }

    // Отправляем медиа в избранное
    await client.sendFile(savedMessages, {
      file: filePath,
      caption: caption,
      forceDocument: false,
    });

    console.log("✅ Sent to Saved Messages");
  } catch (error) {
    logger.error("Error sending to saved messages:", error);
    console.log("❌ Failed to send to Saved Messages:", error.message);
  }
}

/**
 * Получение расширения файла на основе типа медиа
 */
function getFileExtension(story) {
  try {
    const media = story.media;

    if (media.className === "Photo") {
      return "jpg";
    } else if (media.className === "Document") {
      // Для видео
      if (media.mimeType) {
        if (media.mimeType.includes("mp4")) return "mp4";
        if (media.mimeType.includes("webm")) return "webm";
        if (media.mimeType.includes("mov")) return "mov";
      }

      // Проверяем атрибуты документа
      if (media.attributes) {
        for (const attr of media.attributes) {
          if (attr.className === "DocumentAttributeVideo") {
            return "mp4";
          }
          if (attr.className === "DocumentAttributeFilename") {
            const fileName = attr.fileName || "";
            if (fileName.includes(".mp4")) return "mp4";
            if (fileName.includes(".webm")) return "webm";
            if (fileName.includes(".mov")) return "mov";
            if (fileName.includes(".jpg")) return "jpg";
            if (fileName.includes(".png")) return "png";
          }
        }
      }

      return "mp4"; // По умолчанию для документов
    }

    return "bin";
  } catch (error) {
    console.log("⚠️ Could not determine file extension, using default");
    return "bin";
  }
}

/**
 * Проверка, является ли история свежей
 */
function isStoryRecent(story, maxAgeHours = 24) {
  try {
    const storyDate = new Date(story.date * 1000);
    const now = new Date();
    const diffHours = (now - storyDate) / (1000 * 60 * 60);
    return diffHours <= maxAgeHours;
  } catch (error) {
    return true; // Если не можем определить дату, считаем свежей
  }
}

/**
 * Получение информации о истории для логов
 */
function getStoryInfo(story) {
  try {
    const info = {
      id: story.id,
      date: new Date(story.date * 1000).toISOString(),
      type: story.media.className,
    };

    if (story.media.className === "Document" && story.media.mimeType) {
      info.mimeType = story.media.mimeType;
    }

    if (story.media.className === "Document" && story.media.attributes) {
      for (const attr of story.media.attributes) {
        if (attr.className === "DocumentAttributeVideo") {
          info.duration = attr.duration;
          info.isVideo = true;
        }
        if (attr.className === "DocumentAttributeFilename") {
          info.fileName = attr.fileName;
        }
      }
    }

    return info;
  } catch (error) {
    return { error: "Could not parse story info" };
  }
}

/**
 * Получение статистики по скачанным файлам
 */
async function getDownloadStats(username) {
  try {
    const downloadDir = path.join(config.downloadPath, username);

    try {
      const files = await fs.readdir(downloadDir);
      const stats = {
        total: files.length,
        photos: 0,
        videos: 0,
        others: 0,
        totalSize: 0,
      };

      for (const file of files) {
        const filePath = path.join(downloadDir, file);
        const fileStats = await fs.stat(filePath);
        stats.totalSize += fileStats.size;

        if (file.endsWith(".jpg") || file.endsWith(".png")) {
          stats.photos++;
        } else if (
          file.endsWith(".mp4") ||
          file.endsWith(".webm") ||
          file.endsWith(".mov")
        ) {
          stats.videos++;
        } else {
          stats.others++;
        }
      }

      stats.totalSizeMB = (stats.totalSize / (1024 * 1024)).toFixed(2);
      return stats;
    } catch {
      return { total: 0, photos: 0, videos: 0, others: 0, totalSizeMB: "0" };
    }
  } catch (error) {
    logger.error("Error getting download stats:", error);
    return null;
  }
}

/**
 * Очистка старых файлов
 */
async function cleanupOldFiles(username, maxAgeDays = 30) {
  try {
    const downloadDir = path.join(config.downloadPath, username);
    const files = await fs.readdir(downloadDir);
    const cutoffTime = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;

    let deletedCount = 0;

    for (const file of files) {
      const filePath = path.join(downloadDir, file);
      const stats = await fs.stat(filePath);

      if (stats.mtimeMs < cutoffTime) {
        await fs.unlink(filePath);
        deletedCount++;
      }
    }

    console.log(`🧹 Cleaned up ${deletedCount} old files for ${username}`);
    return deletedCount;
  } catch (error) {
    logger.error("Error cleaning up files:", error);
    return 0;
  }
}

module.exports = {
  monitorStories,
  getAllUserStories,
  getRecentUserStories,
  processAndSaveStory,
  downloadStory,
  sendToSavedMessages,
  getFileExtension,
  isStoryRecent,
  getStoryInfo,
  getDownloadStats,
  cleanupOldFiles,
};
