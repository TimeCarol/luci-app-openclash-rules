# frozen_string_literal: true

require 'digest/sha2'
require_relative 'catalog'

module OpenClashRules
  class Sync
    DIR = '/etc/openclash/rule_provider'
    MARKER = "# openclash-rules cache v1\n"
    SOURCES = Catalog::ITEMS.to_h { |item| [item.fetch('id'), item] }.freeze

    def initialize(directory, adapter)
      @directory = File.realpath(directory)
      @adapter = adapter
      @status = File.join(@directory, '.ocr-status.json')
    end

    def self.bindings(draft)
      list = draft.fetch('sources', [])
      valid = list.is_a?(Array) && list.all? do |b|
        b.is_a?(Hash) && SOURCES.key?(b['id']) &&
          (%w[DIRECT REJECT] + draft.fetch('groups')).include?(b['target'])
      end
      raise Invalid, '来源或绑定分组无效' unless valid && list.map { |b| b['id'] }.uniq.size == list.size

      list
    end

    def self.definition(id)
      raise Invalid unless SOURCES.key?(id)

      { 'type' => 'file', 'behavior' => 'classical', 'format' => 'yaml',
        'path' => "./rule_provider/ocr-#{id}.yaml" }
    end

    def self.cache_path(directory, id)
      File.join(directory, File.basename(definition(id)['path']))
    end

    def self.owned(path)
      raise Invalid, '缓存路径冲突' if File.symlink?(path)
      return unless File.exist?(path)
      raise Invalid, '缓存路径冲突' unless File.file?(path) && File.size(path) <= 4 * Catalog::LIMIT

      content = File.read(path)
      raise Invalid, '缓存文件不属于插件' unless content.start_with?(MARKER)

      content
    end

    def status
      File.file?(@status) && !File.symlink?(@status) ? JSON.parse(File.read(@status)) : {}
    rescue JSON::ParserError
      {}
    end

    def run(bindings, active)
      File.open(@directory, 'r') do |lock|
        raise Invalid, '正在同步' unless lock.flock(File::LOCK_EX | File::LOCK_NB)

        report = status
        bindings.each do |binding|
          id = binding.fetch('id')
          old = report.fetch(id, {})
          begin
            row = update(SOURCES.fetch(id), active.include?(id))
            report[id] = row.merge('last_success' => Time.now.to_i)
          rescue StandardError => e
            report[id] = { 'last_success' => old['last_success'], 'state' => 'error',
                           'message' => e.is_a?(Invalid) ? e.message : '无法下载或写入' }
          end
        end
        atomic(@status, JSON.generate(report))
        report
      end
    end

    private

    def atomic(path, bytes)
      temp = "#{path}.#{Process.pid}.tmp"
      File.open(temp, 'wx', 0o600) do |f|
        f.write(bytes)
        f.fsync
      end
      File.rename(temp, path)
    ensure
      File.unlink(temp) if temp && File.file?(temp) && !File.symlink?(temp)
    end

    def update(item, active)
      id = item.fetch('id')
      path = self.class.cache_path(@directory, id)
      old = self.class.owned(path)
      previous = old ? YAML.safe_load(old).fetch('payload') : []
      data = @adapter.download(item)
      merged = Catalog.merge([item.merge('data' => data)], local: item.fetch('local', []), previous: previous)
      rules = merged['rules']
      if rules.size * 2 < previous.size || (!previous.empty? && rules.size > previous.size * 3)
        raise Invalid, '数量异常，已保留缓存'
      end
      changed = previous != rules
      if changed
        body = MARKER + YAML.dump('payload' => rules)
        raise Invalid, '超出缓存上限' if body.bytesize > Catalog::LIMIT * 4

        atomic(path, body)
        if active
          begin
            raise Invalid unless @adapter.refresh("ocr-#{id}")
          rescue StandardError
            old ? atomic(path, old) : File.unlink(path)
            @adapter.refresh("ocr-#{id}") if old
            raise Invalid, '刷新失败，已回退文件'
          end
        end
      end
      state = active ? (changed ? 'refreshed' : 'unchanged') : 'pending'
      { 'state' => state, 'count' => rules.size, 'added' => merged['added'].size,
        'removed' => merged['removed'].size }
    end
  end
end
