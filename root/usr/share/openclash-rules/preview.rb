# frozen_string_literal: true

require 'yaml'

module OpenClashRules
  MAX_BYTES = 256 * 1024
  BUILTINS = %w[DIRECT REJECT].freeze
  LABEL = /\A[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\z/
  class Invalid < StandardError; end

  # Read only the YAML structures used by the policy. No implicit type
  # conversions, object construction, aliases or duplicate-key overwrites.
  def self.decode(node, depth = 0)
    raise Invalid, 'YAML 嵌套层数超限' if depth > 3
    raise Invalid, '禁止 YAML 标签与锚点' if node.tag || node.anchor

    case node
    when Psych::Nodes::Mapping
      result = {}
      node.children.each_slice(2) do |key, value|
        raise Invalid, '键必须为文本' unless key.scalar?

        name = decode(key, depth + 1)
        raise Invalid, '重复的字段名' if result.key?(name)

        result[name] = decode(value, depth + 1)
      end
      result
    when Psych::Nodes::Sequence
      node.children.map { |child| decode(child, depth + 1) }
    when Psych::Nodes::Scalar
      node.value
    else
      raise Invalid, '不支持的 YAML 节点'
    end
  end

  def self.domain(value, field)
    raise Invalid, "#{field} 必须为域名" unless value.is_a?(String) && value.ascii_only?

    name = value.downcase.delete_suffix('.')
    labels = name.split('.', -1)
    unless name.bytesize.between?(1, 253) && labels.all? { |part| LABEL.match?(part) } &&
           !name.match?(/\A[0-9.]+\z/)
      raise Invalid, "#{field} 域名格式无效"
    end
    name
  end

  Rule = Struct.new(:type, :domain, :target) do
    def match?(host)
      host == domain || (type == 'DOMAIN-SUFFIX' && host.end_with?(".#{domain}"))
    end

    def to_s
      [type, domain, target].join(',')
    end
  end

  def self.parse(source)
    raise Invalid, '输入超过 256 KiB' if source.bytesize > MAX_BYTES
    raise Invalid, '输入需要 UTF-8 编码' unless source.valid_encoding?

    documents = Psych.parse_stream(source).children
    raise Invalid, '需要一个 YAML 文档' unless documents.size == 1 && documents.first.root

    data = decode(documents.first.root)
    unless data.is_a?(Hash) && data.keys.sort == %w[groups rules version] && data['version'] == '1'
      raise Invalid, '需要 version 1、groups 和 rules'
    end

    groups = data['groups']
    unless groups.is_a?(Array) && groups.uniq.size == groups.size && groups.all? do |name|
      name.is_a?(String) && !name.empty? && name == name.strip &&
        !name.match?(/[,[:cntrl:]]/) && !BUILTINS.include?(name)
    end
      raise Invalid, '分组名称为空、重复、保留或含非法字符'
    end

    targets = (BUILTINS + groups).to_h { |name| [name, true] }
    raise Invalid, 'rules 必须为数组' unless data['rules'].is_a?(Array)

    data['rules'].each_with_index.map do |entry, index|
      field = "rules[#{index + 1}]"
      unless entry.is_a?(Hash) && entry.keys.sort == %w[domain target type]
        raise Invalid, "#{field} 需要 type、domain 和 target"
      end
      raise Invalid, "#{field} 不支持的类型" unless %w[DOMAIN DOMAIN-SUFFIX].include?(entry['type'])
      raise Invalid, "#{field} 引用了未知分组" unless targets.key?(entry['target'])

      Rule.new(entry['type'], domain(entry['domain'], field), entry['target'])
    end
  rescue Psych::Exception
    raise Invalid, '无法解析 YAML 文档'
  end

  def self.preview(rules, query)
    host = domain(query, '查询')
    matches = []
    rules.each_with_index do |rule, index|
      next unless rule.match?(host)

      matches << [matches.empty? ? 'FIRST' : 'LATER', index + 1, rule.to_s].join("\t")
    end
    matches.empty? ? ['FALLTHROUGH'] : matches
  end
end

if $PROGRAM_NAME == __FILE__
  begin
    unless ARGV == ['render'] || (ARGV.size == 2 && ARGV.first == 'match')
      raise OpenClashRules::Invalid, '用法 ruby preview.rb render | match DOMAIN'
    end
    source = $stdin.read(OpenClashRules::MAX_BYTES + 1)
    raise OpenClashRules::Invalid, '缺少策略文档' unless source

    source.force_encoding('UTF-8')
    rules = OpenClashRules.parse(source)
    if ARGV.first == 'render'
      puts YAML.dump('rules' => rules.map(&:to_s))
    else
      puts OpenClashRules.preview(rules, ARGV.last)
    end
  rescue OpenClashRules::Invalid => e
    warn e.message
    exit 2
  end
end
