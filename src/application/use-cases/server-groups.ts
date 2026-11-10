import type { ServerGroupInput, ServerGroupRepository } from '@/domain/entities/server';

export function validateGroup(input: ServerGroupInput): ServerGroupInput {
  const name = input.name.trim();
  if (!name || [...name].length > 50 || /[\u0000-\u001f\u007f]/u.test(name)) throw new Error('分组名称需为 1–50 个字符，不能包含控制字符。');
  if (name === '未分组') throw new Error('“未分组”为系统保留名称。');
  if (!/^#[0-9a-f]{6}$/iu.test(input.color)) throw new Error('请选择有效的分组颜色。');
  return { name, color: input.color.toLowerCase() };
}

export function createGroupUseCases(repository: ServerGroupRepository) {
  return {
    list: () => repository.list(),
    create: (input: ServerGroupInput) => repository.create(validateGroup(input)),
    update: (id: string, input: ServerGroupInput) => repository.update(id, validateGroup(input)),
    reorder: (ids: string[]) => repository.reorder(ids),
    remove: (id: string) => repository.remove(id)
  };
}
