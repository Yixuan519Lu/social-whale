export default [
  {command:'pokedex_guess',input:'查看进度',requests:0,expectedEvidence:'我藏好了一只宝可梦。先报个名字试试？你有 10 次机会。'},
  {command:'pokedex_guess',input:'不存在的名字',requests:0,expectedEvidence:'我没认出这个名字。可以用简繁中文、英文或全国图鉴编号，这次不计数。'},
]
