#include "esp_camera.h"
#include <WiFi.h>
#include "fb_gfx.h"
#include "fd_forward.h" // 顔検知ライブラリ

// --- 設定エリア ---
const char* ssid = "YOUR_WIFI_SSID";         // Wi-Fiの名前
const char* password = "YOUR_WIFI_PASSWORD"; // Wi-Fiのパスワード

#define SOLENOID_PIN 13  // MOSFETに繋ぐピン（GPIO 13）
#define UNLOCK_TIME 3000 // 鍵を開け続ける時間（ミリ秒）

// ESP32-CAM (AI-Thinker) のピン設定
#define PWDN_GPIO_NUM     32
#define RESET_GPIO_NUM    -1
#define XCLK_GPIO_NUM      0
#define SIOD_GPIO_NUM     26
#define SIOC_GPIO_NUM     27
#define Y9_GPIO_NUM       35
#define Y8_GPIO_NUM       34
#define Y7_GPIO_NUM       39
#define Y6_GPIO_NUM       36
#define Y5_GPIO_NUM       21
#define Y4_GPIO_NUM       19
#define Y3_GPIO_NUM       18
#define Y2_GPIO_NUM        5
#define VSYNC_GPIO_NUM    25
#define HREF_GPIO_NUM     23
#define PCLK_GPIO_NUM     22

void setup() {
  Serial.begin(115200);
  pinMode(SOLENOID_PIN, OUTPUT);
  digitalWrite(SOLENOID_PIN, LOW); // 最初は閉じておく

  // カメラの設定
  camera_config_t config;
  config.ledc_channel = LEDC_CHANNEL_0;
  config.ledc_timer = LEDC_TIMER_0;
  config.pin_d0 = Y2_GPIO_NUM;
  config.pin_d1 = Y3_GPIO_NUM;
  config.pin_d2 = Y4_GPIO_NUM;
  config.pin_d3 = Y5_GPIO_NUM;
  config.pin_d4 = Y6_GPIO_NUM;
  config.pin_d5 = Y7_GPIO_NUM;
  config.pin_d6 = Y8_GPIO_NUM;
  config.pin_d7 = Y9_GPIO_NUM;
  config.pin_xclk = XCLK_GPIO_NUM;
  config.pin_pclk = PCLK_GPIO_NUM;
  config.pin_vsync = VSYNC_GPIO_NUM;
  config.pin_href = HREF_GPIO_NUM;
  config.pin_sscb_sda = SIOD_GPIO_NUM;
  config.pin_sscb_scl = SIOC_GPIO_NUM;
  config.pin_pwdn = PWDN_GPIO_NUM;
  config.pin_reset = RESET_GPIO_NUM;
  config.xclk_freq_hz = 20000000;
  config.pixel_format = PIXFORMAT_JPEG;
  
  if(psramFound()){
    config.frame_size = FRAMESIZE_QVGA; // 顔検知はQVGAくらいが高速
    config.jpeg_quality = 10;
    config.fb_count = 2;
  } else {
    config.frame_size = FRAMESIZE_SVGA;
    config.jpeg_quality = 12;
    config.fb_count = 1;
  }

  // カメラ起動
  esp_err_t err = esp_camera_init(&config);
  if (err != ESP_OK) {
    Serial.printf("Camera init failed with error 0x%x", err);
    return;
  }

  Serial.println("大岡山1号機 起動完了...");
}

void loop() {
  camera_fb_t * fb = NULL;
  fb = esp_camera_fb_get(); // 画像を取得
  if (!fb) {
    Serial.println("Camera capture failed");
    return;
  }

  // 顔検知の実行
  mtmn_config_t mtmn_config = mtmn_init_config();
  dl_matrix3du_t *image_matrix = dl_matrix3du_alloc(1, fb->width, fb->height, 3);
  fmt2rgb888(fb->buf, fb->len, fb->format, image_matrix->item);
  esp_camera_fb_return(fb);

  box_array_t *net_boxes = face_detect(image_matrix, &mtmn_config);

  if (net_boxes) {
    Serial.println("顔を検知！ 鍵を開けます。");
    digitalWrite(SOLENOID_PIN, HIGH); // 解錠！
    delay(UNLOCK_TIME);               // 3秒待機
    digitalWrite(SOLENOID_PIN, LOW);  // 施錠
    
    free(net_boxes->score);
    free(net_boxes->box);
    free(net_boxes->landmark);
    free(net_boxes);
  }

  dl_matrix3du_free(image_matrix);
  delay(100); // 連続検知しすぎないよう少し待つ
}