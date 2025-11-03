require("dotenv").config();

console.log("🔧 Checking configuration...\n");

const required = ["API_ID", "API_HASH"];
const optional = ["PHONE_NUMBER", "CHECK_INTERVAL", "MAX_STORIES_AGE"];

let allGood = true;

console.log("📋 Required variables:");
required.forEach((key) => {
  if (process.env[key]) {
    console.log(
      `✅ ${key}: ${
        key === "API_HASH"
          ? "***" + process.env[key].slice(-4)
          : process.env[key]
      }`
    );
  } else {
    console.log(`❌ ${key}: MISSING`);
    allGood = false;
  }
});

console.log("\n📋 Optional variables:");
optional.forEach((key) => {
  if (process.env[key]) {
    console.log(`✅ ${key}: ${process.env[key]}`);
  } else {
    console.log(`⚠️  ${key}: not set (using default)`);
  }
});

if (!allGood) {
  console.log("\n❌ Please fill in all required variables in .env file");
  console.log("💡 Get API credentials from: https://my.telegram.org");
  process.exit(1);
} else {
  console.log("\n✅ Configuration looks good!");
}
