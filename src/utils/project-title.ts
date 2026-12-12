export function needsTitle(title: string): boolean {
  return ['', '新建作品', '导入作品', 'インポート作品'].includes(title.trim());
}
