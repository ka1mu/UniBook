// アプリケーション全体の設定を管理するファイル

export const AppConfig = {
  // どちらの場所を使用するか ('home' または 'ookayama')
  ACTIVE_LOCATION: 'home',

  // GPSの距離制限を有効にするかどうか (true: 有効, false: 常にOKとする)
  ENABLE_GPS_CHECK: false,

  // ロッカーとの許容距離（メートル）
  ALLOWED_DISTANCE_METERS: 100,
};
