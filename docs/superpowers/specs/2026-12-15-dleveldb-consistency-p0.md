# dleveldb 一致性 P0 审计与最小修复

日期：2026-12-15  
范围：`deps/dleveldb` 写/读/删/join-repair 路径

## 已确认问题

| ID | 现象 | 根因 | 状态 |
|----|------|------|------|
| C1 | 删除后 join/repair 可能把旧值写回 | `store.delete` 硬删；`repairFrom` 见远端值且本地 null 就 put | **已修**：墓碑 `DLD2` + repair 扫 `includeDeleted` |
| C2 | 同机多副本读到陈旧值 | `localAnyGet` 返回第一份命中，不比 mtime | **已修**：`inspect` + `pickNewest`（epoch 优先） |
| C3 | repair/复制丢失远端版本时间 | `replicateLocalPut` 无条件 `Date.now()` | **已修**：复制/repair 传 `mtimeMs`+`epoch` |
| C4 | 本地已删仍可能从远端读出旧值 | 本地 get 空后直接 first-hit 远程 | **已修**：读路径以本地版本为 floor |
| F1 | primary down 时 failover 写无 fencing | 旧 primary 恢复后可能覆盖更新值 | **已修**：per-key `epoch`，failover `+1`，复制拒绝更低 epoch |
| F2 | 时钟回拨导致 mtime 误判 | 版本完全依赖 wall clock | **部分**：`nextMtime` 保证单键单调；跨节点仍靠 epoch |

## 版本规则

比较顺序：`epoch` 降序，再 `mtimeMs` 降序。

- 正常 primary 写：`observeVersion` 后保持当前 `epoch`，`mtimeMs = nextMtime(...)`
- Failover 写：`epoch = observed.epoch + 1`
- 复制：`compareVersion(incoming, existing) < 0` → `STALE_EPOCH`（409），不计入写法定人数 ack
- 记录格式：`DLK2` / `DLD2`（含 u32 epoch）；仍可读旧 `DLKV` / `DLDL`（epoch=0）

## 复现要点（修前）

1. **删除复活**：三副本 put → primary delete（硬删）→ 落后副本仍有旧值 → join repair 写回。
2. **陈旧读**：同节点多份副本 mtime 不同 → first-hit 返回旧值。
3. **旧 primary 覆盖**：failover 写新值后旧 primary 以更高 wall-clock 写回（无 epoch 时）。

## 读法定人数、读修复与墓碑 GC

- 读只问偏好列表。成功应答数达到 `readQuorum`（默认多数）后，返回其中最新版本；最新是墓碑则读到空。
- 默认 `readQuorumStrict=false`：应答不足法定人数时不报错，退化为「在应答里取最新」，保住可用性。设 `DLEVELDB_READ_QUORUM_STRICT=1` 才是强一致读（不足则 `QUORUM_FAILED`）。
- 读修复：拿到最新版本后，把「有记录但更旧」的存活副本异步补齐（`planReadRepair`）。缺失和不可达副本不补，避免无谓的复制风暴。
- `gcTombstones`：墓碑年龄超过 `tombstoneTtlMs`（默认 24h），且偏好列表上至少 `readQuorum` 份确认删除，才 `purge`。缺失或仍存活的副本不算确认。稳定周期里按 `tombstoneGcIntervalMs`（默认 60s）触发。

## Failover 租约

- 主节点不可达时，协调器先用 `/_dleveldb/kv/lease-grant` 向存活的偏好节点要租约，拿到写法定人数票数才继续。
- 租约按 key 记录，`failoverLeaseMs`（默认 5s）到期自动释放；同一 holder 可续租，别人持有则返回 `NOT_PRIMARY`。
- 租约只缩小同时抢占的窗口，最终版本正确性仍由 `epoch` fencing 保证。

## 后续（非本轮）

- 租约持久化（当前只在内存，节点重启后租约消失）。
- 后台反熵扫描（现在修复靠 join 与读触发）。
